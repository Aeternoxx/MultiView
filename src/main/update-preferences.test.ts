import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readUpdateChannel, writeUpdateChannel } from './update-preferences'

const app = vi.hoisted(() => ({
  getPath: vi.fn(),
  getVersion: vi.fn()
}))

vi.mock('electron', () => ({ app }))

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'multiview-channel-'))
  app.getPath.mockReturnValue(directory)
  app.getVersion.mockReturnValue('1.3.4')
})

afterEach(() => {
  for (const name of ['update-preferences.json', 'update-preferences.json.tmp']) {
    const path = join(directory, name)
    if (existsSync(path)) unlinkSync(path)
  }
  rmdirSync(directory)
})

describe('update preferences', () => {
  it('defaults existing installations to stable', () => {
    expect(readUpdateChannel()).toBe('stable')
  })

  it('keeps the explicit choice across app versions', () => {
    writeUpdateChannel('beta')
    expect(readUpdateChannel()).toBe('beta')
    app.getVersion.mockReturnValue('1.4.0-beta.1')
    writeUpdateChannel('stable')
    expect(readUpdateChannel()).toBe('stable')
  })

  it('opts manually installed beta builds into beta and keeps that preference after promotion', () => {
    app.getVersion.mockReturnValue('1.4.0-beta.1')
    expect(readUpdateChannel()).toBe('beta')
    app.getVersion.mockReturnValue('1.4.0')
    expect(readUpdateChannel()).toBe('beta')
  })

  it('falls back to stable for invalid preferences on a stable installation', () => {
    writeFileSync(join(directory, 'update-preferences.json'), '"alpha"', 'utf8')
    expect(readUpdateChannel()).toBe('stable')
  })
})
