import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearProbeCache, probeStreamCached } from './probe'

const ACTIVE_ANSWER = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 26\r\na=mid:0\r\na=ssrc:1 cname:x\r\n'
const INACTIVE_ANSWER = 'v=0\r\nm=video 0 UDP/TLS/RTP/SAVPF 0\r\na=mid:0\r\na=inactive\r\n'

function response(ok: boolean, body: string): Response {
  return { ok, status: ok ? 201 : 404, text: async () => body } as Response
}

afterEach(() => {
  clearProbeCache()
  vi.unstubAllGlobals()
})

describe('probe result', () => {
  it('is online when the server answers with an active video m-line', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(true, ACTIVE_ANSWER)))
    expect(await probeStreamCached('https://example.com/camera/whep')).toBe(true)
  })

  it('is offline when the video m-line comes back inactive', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(true, INACTIVE_ANSWER)))
    expect(await probeStreamCached('https://example.com/camera/whep')).toBe(false)
  })

  it('is offline when the server rejects the offer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(false, 'no stream is available')))
    expect(await probeStreamCached('https://example.com/camera/whep')).toBe(false)
  })
})

describe('probe invalidation', () => {
  it('ignores a positive result from before a refresh, even on the first probe of an URL', async () => {
    const pending: Array<(value: Response) => void> = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))))

    const url = 'https://example.com/camera/whep'
    const oldProbe = probeStreamCached(url)
    clearProbeCache()
    const second = probeStreamCached(url)
    pending[1](response(false, 'gone'))
    expect(await second).toBe(false)

    pending[0](response(true, ACTIVE_ANSWER))
    expect(await oldProbe).toBeNull()
    // The latest probe was offline, and the previous positive result cannot
    // make the camera launchable again.
    expect(await probeStreamCached(url)).toBe(false)
    // Only the two real probes reached the network; the last result came from
    // the cache written by the offline probe.
    expect(pending).toHaveLength(2)
  })
})