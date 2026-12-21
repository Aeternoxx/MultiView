import { describe, expect, it } from 'vitest'
import { buildGsrArgs, buildGsrPreview } from './gsrArgs'
import { DEFAULT_GSR_OPTIONS, normalizeGsrOptions } from './gsrOptions'

describe('GSR arguments', () => {
  it('masks authentication in the preview while preserving it for the process', () => {
    const url = 'https://user:password@example.com/room/whip?token=whip-secret'
    const options = { ...DEFAULT_GSR_OPTIONS, auth: 'publish-secret', ffmpegOpts: 'private-option' }
    expect(buildGsrArgs(url, options, 'portal')).not.toContain('publish-secret')
    const preview = buildGsrPreview(url, options, 'portal')
    expect(preview).not.toMatch(/password|whip-secret|publish-secret|private-option/)
    expect(preview).toContain('GSR_AUTH=[redacted]')
  })

  it('normalizes malformed configuration from older saves or IPC', () => {
    expect(
      normalizeGsrOptions({
        fps: 999,
        width: null,
        codec: 'invalid',
        auth: 'bad\0value',
        cursor: 1
      })
    ).toMatchObject({ fps: 240, width: 0, codec: 'h264', auth: '', cursor: true })
  })
})
