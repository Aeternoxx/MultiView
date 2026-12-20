import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WhepSessionOptions } from './whep'
import { clearProbeCache, probeStreamCached } from './probe'

const start = vi.hoisted(() => vi.fn())

vi.mock('./whep', () => ({
  WhepSession: class {
    constructor(private readonly options: WhepSessionOptions) {}

    start(url: string): Promise<void> {
      return start(url, this.options)
    }

    async close(): Promise<void> {
      // The test only covers the result of a probe.
    }
  }
}))

afterEach(() => {
  clearProbeCache()
  vi.unstubAllGlobals()
  start.mockReset()
})

describe('probe invalidation', () => {
  it('ignores a positive result from before a refresh, even on the first probe of an URL', async () => {
    const frames: Array<() => void> = []
    vi.stubGlobal('document', {
      body: { appendChild: vi.fn() },
      createElement: () => ({
        style: {},
        videoWidth: 1280,
        videoHeight: 720,
        pause: vi.fn(),
        remove: vi.fn(),
        addEventListener: (_event: string, listener: () => void) => frames.push(listener)
      })
    })

    let finishOldProbe!: () => void
    start.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishOldProbe = resolve
        })
    )
    start.mockImplementationOnce((_url: string, options: WhepSessionOptions) => {
      options.onDrop?.()
      return Promise.resolve()
    })

    const url = 'https://example.com/camera/whep'
    const oldProbe = probeStreamCached(url, [])
    clearProbeCache()
    expect(await probeStreamCached(url, [])).toBe(false)

    frames[0]()
    finishOldProbe()
    expect(await oldProbe).toBeNull()
    // The latest probe was offline, and the previous positive result cannot
    // make the camera launchable again.
    expect(await probeStreamCached(url, [])).toBe(false)
    expect(start).toHaveBeenCalledTimes(2)
  })
})
