/**
 * The probe mirrors the Tauri build: one short-lived WHEP offer asking for
 * video only, answered by the server with its SDP. A 2xx whose answer keeps
 * the video m-line active proves the stream is live — no ICE, DTLS or decoding
 * involved. That matters for streams whose codec this machine cannot decode
 * (an H265-only stream on a Chromium build without HEVC): the old frame-waiting
 * probe could never see a frame and reported them absent forever.
 */
const PROBE_TIMEOUT_MS = 4_000
const CACHE_TTL_MS = 20_000

type CacheEntry = { result: boolean; checkedAt: number }

const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<boolean | null>>()
const generations = new Map<string, number>()

function generationOf(url: string): number {
  return generations.get(url) ?? 0
}

/**
 * Video-only offer, as in the Tauri probe: no audio m-line, so a server that
 * answers with an active video m-line is streaming video regardless of the
 * codecs this machine happens to support.
 */
const PROBE_OFFER = [
  'v=0',
  'o=- 4611731400430051334 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=extmap-allow-mixed',
  'a=group:BUNDLE 0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 98 102 26 44',
  'c=IN IP4 0.0.0.0',
  'a=rtcp:9 IN IP4 0.0.0.0',
  'a=ice-ufrag:abcd',
  'a=ice-pwd:0123456789abcdef0123456789abcdef',
  'a=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99',
  'a=setup:actpass',
  'a=mid:0',
  'a=recvonly',
  'a=rtcp-mux',
  'a=rtpmap:96 VP8/90000',
  'a=rtpmap:98 VP9/90000',
  'a=rtpmap:102 H264/90000',
  'a=rtpmap:26 H265/90000',
  'a=rtpmap:44 AV1/90000',
  ''
].join('\r\n')

/** True when the answer keeps the video m-line on a real port and not inactive. */
function videoIsActive(answer: string): boolean {
  const match = /m=video\s+(\d+)/.exec(answer)
  if (!match || match[1] === '0') return false

  const start = match.index
  const next = answer.indexOf('m=', start + 1)
  const section = answer.slice(start, next === -1 ? answer.length : next)
  return !section.includes('a=inactive')
}

export async function probeStream(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp', Accept: 'application/sdp' },
      body: PROBE_OFFER,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })

    if (!response.ok) return false
    return videoIsActive(await response.text())
  } catch {
    return false
  }
}

/**
 * Deduplicates probes per URL and caches the result. A stopped tile therefore
 * costs at most one request per minute, never one per render.
 */
export async function probeStreamCached(
  url: string,
  maxAgeMs = CACHE_TTL_MS
): Promise<boolean | null> {
  const hit = cache.get(url)
  if (hit && Date.now() - hit.checkedAt < maxAgeMs) return hit.result

  const pending = inFlight.get(url)
  if (pending) return pending

  const generation = generationOf(url)

  const promise = probeStream(url)
    .then((result) => {
      // An invalidation happened while this probe was running: its result is
      // already stale, so do not cache it.
      if (generationOf(url) !== generation) return null
      cache.set(url, { result, checkedAt: Date.now() })
      return result
    })
    .catch(() => (generationOf(url) === generation ? false : null))
    .finally(() => {
      // A newer probe may have replaced this one after an invalidation.
      if (inFlight.get(url) === promise) inFlight.delete(url)
    })

  inFlight.set(url, promise)
  return promise
}

/** Drops the cached result for one URL so the next probe is authoritative. */
export function invalidateProbeCache(url: string): void {
  generations.set(url, generationOf(url) + 1)
  cache.delete(url)
  // Do not reuse a probe that started before the invalidation.
  inFlight.delete(url)
}

export function clearProbeCache(): void {
  for (const url of inFlight.keys()) generations.set(url, generationOf(url) + 1)
  cache.clear()
  inFlight.clear()
}