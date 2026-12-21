import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import type { CaptureWindow, GsrStreamOptions } from '../shared/types'
import { buildGsrArgs } from '../shared/gsrArgs'

const executable = 'gpu-screen-recorder'

export function gsrAvailable(): boolean {
  if (process.platform !== 'linux') return false
  try {
    execFileSync(executable, ['--version'], { stdio: 'ignore', timeout: 2_000 })
    return true
  } catch {
    return false
  }
}

async function list(flag: string): Promise<CaptureWindow[]> {
  try {
    const { stdout } = await promisify(execFile)(executable, [flag], { timeout: 5_000 })
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [value, label] = line.split('|')
        return { value, label: label || value }
      })
  } catch {
    return []
  }
}

export const listCaptureOptions = (): Promise<CaptureWindow[]> => list('--list-capture-options')
export const listAudioDevices = (): Promise<CaptureWindow[]> => list('--list-audio-devices')

type GsrStartOptions = { whipUrl: string; options: GsrStreamOptions; source: string }
export type GsrExit = { code: number | null; error: string; portalFailure: boolean }

/** Owns exactly one child and resolves stop only after its streams are closed. */
export class GsrController {
  private child: ChildProcess | null = null
  private exited: Promise<void> = Promise.resolve()

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null
  }

  start({ whipUrl, options, source }: GsrStartOptions, onExit: (result: GsrExit) => void): void {
    if (this.child) throw new Error('GPU Screen Recorder is already running')
    const args = buildGsrArgs(whipUrl, options, source)
    const child = spawn(args[0], args.slice(1), {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GSR_AUTH: options.auth }
    })
    this.child = child
    const errors: string[] = []
    let portalFailure = false
    const secrets = [
      whipUrl,
      options.auth,
      options.ffmpegOpts,
      options.ffmpegVideoOpts,
      options.ffmpegAudioOpts
    ].filter(Boolean)
    const url = new URL(whipUrl)
    secrets.push(...[url.username, url.password, ...url.searchParams.values()].filter(Boolean))
    const redact = (message: string): string => {
      for (const secret of secrets) message = message.split(secret).join('[redacted]')
      return message.replace(/https?:\/\/[^\s]+/gi, '[redacted]')
    }
    const record = (line: string): void => {
      if (!/error|fail|401|403/i.test(line)) return
      if (/portal|screencast|restore.?token/i.test(line)) portalFailure = true
      errors.push(redact(line).slice(0, 500))
      if (errors.length > 4) errors.shift()
    }
    child.stdout?.resume()
    const lines = child.stderr && createInterface({ input: child.stderr })
    lines?.on('line', record)
    child.once('error', (error) => record(`error: ${error.message}`))
    this.exited = new Promise((resolve) => {
      child.once('close', (code) => {
        lines?.close()
        this.child = null
        resolve()
        onExit({ code, error: errors.join(' | '), portalFailure })
      })
    })
  }

  async stop(): Promise<void> {
    const child = this.child
    if (!child) return
    const exited = this.exited
    child.kill('SIGINT')
    const timer = setTimeout(() => child.kill('SIGKILL'), 3_000)
    try {
      await exited
    } finally {
      clearTimeout(timer)
    }
  }
}
