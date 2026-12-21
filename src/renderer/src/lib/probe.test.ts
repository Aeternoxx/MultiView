import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WhepSessionOptions } from './whep'
import { clearProbeCache, probeStreamCached } from './probe'

const start = vi.hoisted(() => vi.fn())
const close = vi.hoisted(() => vi.fn())

vi.mock('./whep', () => ({
  WhepSession: class {
    constructor(private readonly options: WhepSessionOptions) {}

    start(url: string): Promise<void> {
      return start(url, this.options)
    }

    async close(): Promise<void> {
      close()
    }
  }
}))

afterEach(() => {
  clearProbeCache()
  vi.unstubAllGlobals()
  start.mockReset()
  close.mockReset()
})

describe('probe invalidation', () => {
  it('cancels a probe when its last visible consumer closes and starts anew on reopening', async () => {
    vi.stubGlobal('document', {
      body: { appendChild: vi.fn() },
      createElement: () => ({
        style: {},
        pause: vi.fn(),
        remove: vi.fn(),
        addEventListener: vi.fn()
      })
    })
    let finish!: () => void
    start.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    const url = 'https://example.com/camera/whep'
    const first = new AbortController()
    const second = new AbortController()
    const a = probeStreamCached(url, [], undefined, first.signal)
    const b = probeStreamCached(url, [], undefined, second.signal)
    first.abort()
    expect(await a).toBeNull()
    expect(close).not.toHaveBeenCalled()
    second.abort()
    expect(await b).toBeNull()
    expect(close).toHaveBeenCalledTimes(1)
    finish()
    start.mockImplementationOnce((_url: string, options: WhepSessionOptions) => {
      options.onDrop?.()
      return Promise.resolve()
    })
    expect(await probeStreamCached(url, [])).toBe(false)
    expect(start).toHaveBeenCalledTimes(2)
  })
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
