import { app } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { createInterface } from 'node:readline'
import type { BroadcastCommand, BroadcastPaths, BroadcastState } from '../shared/types'

type NativeState = Omit<BroadcastState, 'supported' | 'paths' | 'busy'>
type NativeReply = { state: NativeState; error: string | null }

const PREFIX = 'MINIOBS_JSON '
const ACTIVE_PHASES: BroadcastState['phase'][] = [
  'connecting',
  'waiting-capture',
  'live',
  'reconnecting',
  'stopping'
]

const EMPTY_STATE: NativeState = {
  configured: false,
  phase: 'unconfigured',
  windows: [],
  selected: null,
  error: null,
  warning: null,
  obsVersion: null,
  profile: null,
  collection: null
}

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
    onFailure: (message: string) => void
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

  request(command: string, window?: string, timeout = 45_000): Promise<NativeReply> {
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
      this.child.stdin.write(JSON.stringify({ id, command, window }) + '\n', (error) => {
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

export class BroadcastController {
  private readonly directory = join(app.getPath('userData'), 'miniobs')
  private readonly pathsFile = join(this.directory, 'paths.json')
  private readonly configFile = join(this.directory, 'config.json')
  private worker: MiniObsWorker | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private closing = false
  private state: BroadcastState = {
    ...EMPTY_STATE,
    supported: process.platform === 'win32' && process.arch === 'x64',
    paths: readPaths(this.pathsFile),
    busy: false
  }

  constructor(private readonly broadcast: (state: BroadcastState) => void) {}

  getState(): BroadcastState {
    return { ...this.state }
  }

  private update(patch: Partial<BroadcastState>): void {
    this.state = { ...this.state, ...patch }
    this.broadcast(this.getState())
  }

  private isActive(): boolean {
    return ACTIVE_PHASES.includes(this.state.phase)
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
        if (this.worker === worker && !this.closing) this.update(state)
      },
      (error) => {
        if (this.worker !== worker) return
        this.worker = null
        if (!this.closing) this.update({ phase: 'error', error })
      }
    )
    this.worker = worker
    return worker
  }

  private async request(command: string, window?: string): Promise<void> {
    const worker = await this.ensureWorker()
    const reply = await worker.request(command, window)
    if (reply.error) throw new Error(reply.error)
  }

  private async closeWorker(): Promise<void> {
    const worker = this.worker
    this.worker = null
    await worker?.close()
  }

  private async importConfig(): Promise<void> {
    const resume = this.isActive() && this.state.phase !== 'stopping'
    const hadConfig = existsSync(this.configFile)
    // A rejected import leaves the existing worker and configuration in place.
    await this.request('import')
    await this.closeWorker()
    this.update(EMPTY_STATE)
    try {
      await this.request('refresh')
      if (resume && this.state.selected) await this.request('start')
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
        if (resume && this.state.selected) await this.request('start')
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
  }

  command(command: BroadcastCommand): Promise<BroadcastState> {
    const task = this.queue.then(async () => {
      if (!this.state.supported || this.closing) return this.getState()
      this.update({ busy: true, error: null })
      try {
        switch (command.type) {
          case 'paths':
            await this.setPaths(command.paths)
            break
          case 'import':
            await this.importConfig()
            break
          case 'select':
            await this.request('select', command.window)
            break
          case 'refresh':
          case 'start':
          case 'stop':
            await this.request(command.type)
            break
        }
      } catch (error) {
        if (!this.closing)
          this.update({
            error: error instanceof Error ? error.message : String(error),
            phase: this.isActive() ? this.state.phase : 'error'
          })
      } finally {
        this.update({ busy: false })
      }
      return this.getState()
    })
    this.queue = task
    return task
  }

  async shutdown(): Promise<void> {
    this.closing = true
    await this.closeWorker()
    this.update({ ...EMPTY_STATE, busy: false })
  }
}
