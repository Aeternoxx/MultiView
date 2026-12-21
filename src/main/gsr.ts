import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import type { CaptureWindow, GsrStreamOptions } from '../shared/types'
import { buildGsrArgs } from '../shared/gsrArgs'

/**
 * Linux capture engine: GPU Screen Recorder (GSR) in portal mode. The portal
 * (xdg-desktop-portal ScreenCast over PipeWire) is the only Wayland capture
 * path, and the portal dialog is where the window to capture is picked; the
 * app lists the capture sources GSR offers and streams the result over WHIP.
 */
export function gsrAvailable(): boolean {
  if (process.platform !== 'linux') return false
  try {
    execFileSync('gpu-screen-recorder', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** Parses an `id|label` listing (capture options, audio devices) into sources. */
function parseListing(out: string): CaptureWindow[] {
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const value = line.split('|')[0]
      return { label: line, value }
    })
}

/** Parses `--list-capture-options` into selectable sources. */
export function listCaptureOptions(): CaptureWindow[] {
  try {
    return parseListing(
      execFileSync('gpu-screen-recorder', ['--list-capture-options'], {
        encoding: 'utf8',
        timeout: 5_000
      })
    )
  } catch {
    return []
  }
}

/** Parses `--list-audio-devices` into selectable audio inputs. */
export function listAudioDevices(): CaptureWindow[] {
  try {
    return parseListing(
      execFileSync('gpu-screen-recorder', ['--list-audio-devices'], {
        encoding: 'utf8',
        timeout: 5_000
      })
    )
  } catch {
    return []
  }
}

export type GsrStartOptions = {
  whipUrl: string
  options: GsrStreamOptions
  /** Capture source: 'portal' or a monitor/region name from the source list. */
  source: string
}

/**
 * One GSR process per broadcast: `-w portal` captures through the desktop
 * portal, `-c whip` publishes to the WHIP endpoint. GSR runs until it is
 * interrupted, so stopping means sending it SIGINT.
 */
export class GsrController {
  private child: ChildProcess | null = null
  private lastError = ''

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null
  }

  start(
    { whipUrl, options, source }: GsrStartOptions,
    onExit: (code: number | null, lastError: string) => void
  ): void {
    this.stop()
    this.lastError = ''
    const args = buildGsrArgs(whipUrl, options, source)
    this.child = spawn(args[0], args.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] })
    // Keep the last server-side complaint (401, refused offer…) so the app can
    // show why GSR died instead of a bare exit code.
    if (this.child.stderr) {
      const lines: string[] = []
      this.child.stderr.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString().split('\n')) {
          if (!line.includes('error')) continue
          lines.push(line.trim())
          if (lines.length > 4) lines.shift()
          this.lastError = lines.join(' | ')
        }
      })
    }
    this.child.on('error', () => onExit(null, this.lastError))
    this.child.on('exit', (code) => {
      this.child = null
      onExit(code, this.lastError)
    })
  }

  stop(): void {
    const child = this.child
    if (!child || child.exitCode !== null) return
    child.kill('SIGINT')
  }
}