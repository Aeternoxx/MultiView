import { afterEach, describe, expect, it, vi } from 'vitest'
import { probeWhepSignaling } from './whepProbe'

const url = 'https://example.com/camera/whep'
const active = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 26\r\na=sendonly\r\n'

afterEach(() => vi.unstubAllGlobals())

describe('WHEP signaling probe', () => {
  it.each([
    active,
    'v=0\r\nm=video 0 UDP/TLS/RTP/SAVPF 26\r\n',
    active.replace('sendonly', 'inactive'),
    active.replace('sendonly', 'recvonly'),
    'v=0\r\na=inactive\r\nm=video 9 UDP/TLS/RTP/SAVPF 104\r\n'
  ])('closes the created WHEP resource regardless of result', async (answer) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(answer, { status: 201, headers: { Location: 'session' } })
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetch)
    expect(await probeWhepSignaling(url)).toBe(answer === active)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(String(fetch.mock.calls[1][0])).toBe('https://example.com/camera/session')
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'DELETE' })
  })

  it('does not follow a resource location on another origin', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(active, {
        status: 201,
        headers: { Location: 'https://other.example/session' }
      })
    )
    vi.stubGlobal('fetch', fetch)
    expect(await probeWhepSignaling(url)).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reports an absent stream on a failed offer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('offline', { status: 404 })))
    expect(await probeWhepSignaling(url)).toBe(false)
  })
})
