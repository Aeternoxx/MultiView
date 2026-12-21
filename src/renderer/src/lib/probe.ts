import { WhepSession } from './whep'
import { probeWhepSignaling } from '@shared/whepProbe'

const PROBE_TIMEOUT_MS = 10_000
const CACHE_TTL_MS = 20_000

type CacheEntry = { result: boolean; checkedAt: number }
type PendingProbe = {
  controller: AbortController
  promise: Promise<boolean | null>
  consumers: number
}

const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, PendingProbe>()
const generations = new Map<string, number>()

function generationOf(url: string): number {
  return generations.get(url) ?? 0
}

/**
 * Opens a short-lived WHEP session and waits for a decoded frame: an OPTIONS
 * response only proves that a web server exists, not that a stream is live.
 */
export async function probeStream(
  url: string,
  iceServers: RTCIceServer[],
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) return false
  // Linux builds may not decode HEVC even when the server is publishing it.
  if (typeof navigator !== 'undefined' && /Linux/i.test(navigator.userAgent)) {
    return probeWhepSignaling(url, signal)
  }
  const video = document.createElement('video')
  video.muted = true
  video.autoplay = true
  video.playsInline = true
  video.style.cssText =
    'position:fixed;left:-10px;top:-10px;width:2px;height:2px;opacity:0.01;pointer-events:none'
  document.body.appendChild(video)

  let finish: (value: boolean) => void = () => undefined
  const resultPromise = new Promise<boolean>((resolve) => {
    finish = resolve
  })

  const session = new WhepSession({
    iceServers,
    connectTimeoutMs: 8000,
    onTrack: (stream) => {
      video.srcObject = stream
      void video.play().catch(() => undefined)
    },
    onDrop: () => finish(false),
    onError: () => finish(false)
  })

  video.addEventListener(
    'loadeddata',
    () => finish(video.videoWidth > 0 && video.videoHeight > 0),
    {
      once: true
    }
  )

  const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS)
  let closing: Promise<void> | undefined
  const closeSession = (): Promise<void> => (closing ??= session.close())
  const abort = (): void => {
    finish(false)
    void closeSession()
  }
  signal?.addEventListener('abort', abort, { once: true })

  try {
    await session.start(url)
  } catch {
    finish(false)
  }

  const result = await resultPromise
  clearTimeout(timer)
  signal?.removeEventListener('abort', abort)

  video.pause()
  video.srcObject = null
  video.remove()

  // Releases the server-side session with DELETE instead of leaking it.
  await closeSession()

  return result
}

/**
 * Deduplicates probes per URL and caches the result. A stopped tile therefore
 * costs at most one short session per minute, never one per render.
 */
export async function probeStreamCached(
  url: string,
  iceServers: RTCIceServer[],
  maxAgeMs = CACHE_TTL_MS,
  signal?: AbortSignal
): Promise<boolean | null> {
  if (signal?.aborted) return null
  const hit = cache.get(url)
  if (hit && Date.now() - hit.checkedAt < maxAgeMs) return hit.result

  let pending = inFlight.get(url)
  if (!pending) {
    const generation = generationOf(url)
    const controller = new AbortController()
    const promise = probeStream(url, iceServers, controller.signal)
      .then((result) => {
        // An invalidation happened while this probe was running: its result is
        // already stale, so do not cache it.
        if (controller.signal.aborted || generationOf(url) !== generation) return null
        cache.set(url, { result, checkedAt: Date.now() })
        return result
      })
      .catch(() => (!controller.signal.aborted && generationOf(url) === generation ? false : null))
      .finally(() => {
        // A newer probe may have replaced this one after an invalidation.
        if (inFlight.get(url)?.promise === promise) inFlight.delete(url)
      })
    pending = { controller, promise, consumers: 0 }
    inFlight.set(url, pending)
  }

  const probe = pending
  probe.consumers++
  return new Promise((resolve) => {
    let done = false
    const finish = (result: boolean | null): void => {
      if (done) return
      done = true
      signal?.removeEventListener('abort', abort)
      probe.consumers--
      resolve(result)
    }
    const abort = (): void => {
      finish(null)
      if (probe.consumers === 0) {
        if (inFlight.get(url) === probe) inFlight.delete(url)
        probe.controller.abort()
      }
    }
    signal?.addEventListener('abort', abort, { once: true })
    probe.promise.then(finish)
  })
}

/** Drops the cached result for one URL so the next probe is authoritative. */
export function invalidateProbeCache(url: string): void {
  generations.set(url, generationOf(url) + 1)
  cache.delete(url)
  // Do not reuse a probe that started before the invalidation.
  inFlight.get(url)?.controller.abort()
  inFlight.delete(url)
}

export function clearProbeCache(): void {
  for (const [url, pending] of inFlight) {
    generations.set(url, generationOf(url) + 1)
    pending.controller.abort()
  }
  cache.clear()
  inFlight.clear()
}
