import { app } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { createInterface } from 'node:readline'
import {
  isAutomaticCaptureMode,
  type BroadcastCommand,
  type BroadcastPaths,
  type BroadcastState,
  type CaptureMode
} from '../shared/types'
import { BroadcastEngine, EMPTY_STATE, whepFromWhip } from './broadcast-engine'

type NativeState = Omit<
  BroadcastState,
  | 'supported'
  | 'paths'
  | 'busy'
  | 'whepUrl'
  | 'engine'
  | 'whipUrl'
  | 'gsrOptions'
  | 'gsrProfiles'
  | 'activeGsrProfile'
  | 'audioDevices'
>
type NativeReply = { state: NativeState; error: string | null }
type NativeArgs = {
  window?: string
  profile?: string
  collection?: string
  scene?: string
  enabled?: boolean
  mode?: CaptureMode
}

const PREFIX = 'MINIOBS_JSON '
function defaultPaths(): BroadcastPaths {
  return {
    obsConfig: join(app.getPath('appData'), 'obs-studio'),
    obsInstall: join(
      process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files',
      'obs-studio'
    )
  }
}

function normalizePaths(paths: BroadcastPaths): BroadcastPaths {
  const normalizePath = (value: string): string => {
    if (typeof value !== 'string' || value.includes('\0')) throw new Error('Invalid OBS path')
    const expanded = value.trim().replace(/^%APPDATA%(?=\\|\/|$)/i, app.getPath('appData'))
    if (!isAbsolute(expanded)) throw new Error('OBS paths must be absolute')
    return normalize(expanded)
  }
  return { obsConfig: normalizePath(paths.obsConfig), obsInstall: normalizePath(paths.obsInstall) }
}

function readPaths(path: string): BroadcastPaths {
  try {
    return normalizePaths(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return defaultPaths()
  }
}

class MiniObsWorker {
  private readonly child: ChildProcessWithoutNullStreams
  private nextId = 0
  private closing = false
  private readonly pending = new Map<
    number,
    {
      resolve: (reply: NativeReply) => void
      reject: (error: Error) => void
      timer: NodeJS.Timeout
    }
  >()
  private readonly exited: Promise<void>

  constructor(
    executable: string,
    config: string,
    paths: BroadcastPaths,
    onState: (state: NativeState) => void,
    onFailure: (message: string) => void,
    onPreview: (image: string) => void
  ) {
    this.child = spawn(
      executable,
      ['--config', config, '--obs-config', paths.obsConfig, '--obs-install', paths.obsInstall],
      { windowsHide: true, stdio: 'pipe' }
    )
    // Keep diagnostic output drained without forwarding native logs to the
    // renderer, since OBS can include endpoint details in its diagnostics.
    this.child.stderr.resume()
    this.child.stdin.on('error', () => undefined)
    const lines = createInterface({ input: this.child.stdout })
    lines.on('line', (line) => {
      if (!line.startsWith(PREFIX)) return
      try {
        const message = JSON.parse(line.slice(PREFIX.length))
        if (message.type === 'preview' && typeof message.image === 'string')
          onPreview(message.image)
        if (message.type === 'state' || message.type === 'response') onState(message.state)
        if (message.type === 'response') {
          const request = this.pending.get(message.id)
          if (request) {
            clearTimeout(request.timer)
            this.pending.delete(message.id)
            request.resolve({ state: message.state, error: message.error })
          }
        } else if (message.type === 'fatal') {
          this.fail(message.error || 'MiniOBS stopped')
        }
      } catch {
        // Ignore malformed diagnostics; requests have a bounded timeout.
      }
    })
    this.exited = new Promise((resolve) => {
      this.child.once('close', (code) => {
        lines.close()
        this.fail(`MiniOBS exited (${code ?? 'signal'})`)
        if (!this.closing) onFailure(`MiniOBS exited (${code ?? 'signal'})`)
        resolve()
      })
    })
    this.child.once('error', (error) => {
      this.fail(error.message)
      if (!this.closing) onFailure(error.message)
    })
  }

  private fail(message: string): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(new Error(message))
    }
    this.pending.clear()
  }

  request(command: string, args?: NativeArgs, timeout = 45_000): Promise<NativeReply> {
    if (this.child.exitCode !== null || !this.child.stdin.writable) {
      return Promise.reject(new Error('MiniOBS unavailable'))
    }
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('MiniOBS request timed out'))
        this.child.kill()
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.child.stdin.write(JSON.stringify({ id, command, ...args }) + '\n', (error) => {
        if (error) {
          clearTimeout(timer)
          this.pending.delete(id)
          reject(error)
        }
      })
    })
  }

  async close(): Promise<void> {
    this.closing = true
    try {
      await this.request('shutdown', undefined, 12_000)
    } catch {
      this.child.kill()
    }
    this.child.stdin.end()
    // The Rust worker releases OBS on EOF as well as on shutdown.
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      this.exited,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          this.child.kill()
          resolve()
        }, 3_000)
      })
    ])
    if (timer) clearTimeout(timer)
  }
}

export class MiniObsEngine extends BroadcastEngine {
  private readonly directory = join(app.getPath('userData'), 'miniobs')
  private readonly pathsFile = join(this.directory, 'paths.json')
  private readonly configFile = join(this.directory, 'config.json')
  private worker: MiniObsWorker | null = null
  private previewEnabled = false

  constructor(
    broadcast: (state: BroadcastState) => void,
    private readonly broadcastPreview: (image: string | null) => void
  ) {
    super(
      {
        ...EMPTY_STATE,
        busy: false,
        engine: 'miniobs',
        supported: process.platform === 'win32' && process.arch === 'x64',
        paths: readPaths(join(app.getPath('userData'), 'miniobs', 'paths.json'))
      },
      broadcast
    )
  }

  private readWhepUrl(): string {
    try {
      const { stream } = JSON.parse(readFileSync(this.configFile, 'utf8'))
      return whepFromWhip(stream.server)
    } catch {
      return ''
    }
  }

  private async ensureWorker(): Promise<MiniObsWorker> {
    if (this.closing || !this.state.supported) throw new Error('MiniOBS requires Windows x64')
    if (this.worker) return this.worker

    const source = app.isPackaged
      ? join(process.resourcesPath, 'miniobs', 'miniobs-worker.exe')
      : join(app.getAppPath(), 'native', 'miniobs', 'target', 'release', 'miniobs-worker.exe')
    const runtime = join(this.directory, 'runtime', app.getVersion())
    await mkdir(runtime, { recursive: true })
    const executable = join(runtime, 'miniobs-worker.exe')
    // OBS's encoder diagnostics need to be written beside the worker.
    await copyFile(source, executable)
    if (this.closing) throw new Error('MiniOBS is closing')
    const worker = new MiniObsWorker(
      executable,
      this.configFile,
      this.state.paths,
      (state) => {
        if (this.worker === worker && !this.closing)
          this.update({ ...state, whepUrl: state.configured ? this.readWhepUrl() : '' })
      },
      (error) => {
        if (this.worker !== worker) return
        this.worker = null
        this.broadcastPreview(null)
        if (!this.closing) this.update({ phase: 'error', error })
      },
      (image) => {
        if (this.worker === worker && this.previewEnabled && !this.closing)
          this.broadcastPreview(image)
      }
    )
    this.worker = worker
    return worker
  }

  private async request(command: string, args?: NativeArgs): Promise<void> {
    const worker = await this.ensureWorker()
    const reply = await worker.request(command, args)
    if (reply.error) throw new Error(reply.error)
  }

  private async closeWorker(): Promise<void> {
    const worker = this.worker
    this.worker = null
    this.broadcastPreview(null)
    await worker?.close()
  }

  private async importConfig(
    command: Extract<BroadcastCommand, { type: 'import' }>
  ): Promise<void> {
    const resume = this.isActive() && this.state.phase !== 'stopping'
    const hadConfig = existsSync(this.configFile)
    // A rejected import leaves the existing worker and configuration in place.
    await this.request('import', {
      profile: command.profile,
      collection: command.collection,
      scene: command.scene
    })
    await this.closeWorker()
    this.update(EMPTY_STATE)
    try {
      await this.request('refresh')
      if (resume && (isAutomaticCaptureMode(this.state.captureMode) || this.state.selected))
        await this.request('start')
      if (this.previewEnabled) await this.request('preview', { enabled: true })
    } catch (error) {
      // If the newly imported configuration cannot initialize OBS, restore
      // the previous snapshot and attempt to resume the previous session.
      if (hadConfig && !this.closing) {
        await this.closeWorker()
        const backup = await readFile(join(this.directory, 'config.0.json'))
        const temporary = this.configFile + '.restore.tmp'
        await writeFile(temporary, backup)
        await rename(temporary, this.configFile)
        await this.request('refresh')
        if (resume && (isAutomaticCaptureMode(this.state.captureMode) || this.state.selected))
          await this.request('start')
        if (this.previewEnabled) await this.request('preview', { enabled: true })
      }
      throw error
    }
  }

  private async setPaths(paths: BroadcastPaths): Promise<void> {
    if (this.isActive()) throw new Error('Arrêtez la diffusion avant de modifier les dossiers OBS.')
    const normalized = normalizePaths(paths)
    if (
      normalized.obsConfig === this.state.paths.obsConfig &&
      normalized.obsInstall === this.state.paths.obsInstall
    )
      return
    await mkdir(this.directory, { recursive: true })
    const temporary = this.pathsFile + '.tmp'
    await writeFile(temporary, JSON.stringify(normalized), 'utf8')
    await rename(temporary, this.pathsFile)
    await this.closeWorker()
    const configured = existsSync(this.configFile)
    this.update({
      ...EMPTY_STATE,
      paths: normalized,
      configured,
      phase: configured ? 'ready' : 'unconfigured'
    })
    await this.request('choices')
  }

  protected async handle(command: BroadcastCommand): Promise<void> {
    switch (command.type) {
      case 'paths':
        await this.setPaths(command.paths)
        break
      case 'import':
        await this.importConfig(command)
        break
      case 'select':
        await this.request('select', { window: command.window })
        break
      case 'mode':
        if (!this.isActive()) this.broadcastPreview(null)
        await this.request('mode', { mode: command.mode })
        break
      case 'override':
        if (!this.isActive()) this.broadcastPreview(null)
        await this.request('override', { enabled: command.enabled })
        break
      case 'preview':
        this.previewEnabled = command.enabled
        if (!command.enabled) this.broadcastPreview(null)
        if (command.enabled || this.worker)
          await this.request('preview', { enabled: command.enabled })
        break
      case 'refresh':
      case 'start':
      case 'stop':
        await this.request(command.type)
        break
      case 'gsrConfig':
      case 'gsrProfileSave':
      case 'gsrProfileLoad':
      case 'gsrProfileDelete':
        throw new Error('GPU Screen Recorder requires Linux')
    }
  }

  protected async close(): Promise<void> {
    await this.closeWorker()
    this.update({ ...EMPTY_STATE, busy: false })
  }
}
