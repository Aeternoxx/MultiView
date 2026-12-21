import { app } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { UpdateChannel } from '../shared/types'

function preferencesPath(): string {
  return join(app.getPath('userData'), 'update-preferences.json')
}

export function readUpdateChannel(): UpdateChannel {
  try {
    const stored: unknown = JSON.parse(readFileSync(preferencesPath(), 'utf8'))
    if (stored === 'stable' || stored === 'beta') return stored
  } catch {
    // Missing or unreadable preferences use the installed version's channel.
  }

  const channel = /-beta(?:\.|$)/.test(app.getVersion()) ? 'beta' : 'stable'
  if (channel === 'beta') {
    try {
      writeUpdateChannel(channel)
    } catch (error) {
      console.error('[MultiView] Unable to save update channel:', error)
    }
  }
  return channel
}

export function writeUpdateChannel(channel: UpdateChannel): void {
  const path = preferencesPath()
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(`${path}.tmp`, JSON.stringify(channel), 'utf8')
  renameSync(`${path}.tmp`, path)
}
