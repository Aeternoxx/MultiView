import { app } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { createInterface } from 'node:readline'
import type { BroadcastCommand, BroadcastPaths, BroadcastState, GsrStreamOptions } from '../shared/types'
import { GsrController, gsrAvailable, listAudioDevices, listCaptureOptions } from './gsr'

type NativeState = Omit<BroadcastState, 'supported' | 'paths' | 'busy' | 'whepUrl'>
type NativeReply = { state: NativeState; error: string | null }
type NativeArgs = { window?: string; profile?: string; collection?: string; enabled?: boolean }

const PREFIX = 'MINIOBS_JSON '
const ACTIVE_PHASES: BroadcastState['phase'][] = [
  'connecting',
  'waiting-capture',
  'live',
  'reconnecting',
  'stopping'
]

/** CBR video bitrate for the GSR portal stream, in kbps. */
const GSR_BITRATE_KBPS = 6_000

const DEFAULT_GSR_OPTIONS: GsrStreamOptions = {
  fps: 60,
  width: 0,
  height: 0,
  codec: 'h264',
  auth: '',
  bitrate: GSR_BITRATE_KBPS,
  rateControl: 'cbr',
  quality: 'very_high',
  frameMode: 'vfr',
  keyintSeconds: 2,
  tune: 'performance',
  encoder: 'gpu',
  fallbackCpuEncoding: false,
  colorRange: 'limited',
  pixelFormat: 'yuv420',
  cursor: true,
  audioInput: 'default_output',
  audioCodec: 'opus',
  audioBitrate: 128,
  lowPower: false,
  writeFirstFrameTs: false,
  excludeMetadata: false,
  // Wayland window capture goes through the portal, whose dialog is where the
  // window/app is picked. Restoring the session silences it but also locks the
  // previous capture, so asking again is the default; the switch in Advanced
  // re-silences it for users who always capture the same source.
  restorePortalSession: false,
  ffmpegOpts: '',
  ffmpegVideoOpts: '',
  ffmpegAudioOpts: ''
}

const CODECS: GsrStreamOptions['codec'][] = [
  'h264',
  'hevc',
  'av1',
  'vp8',
  'vp9',
  'hevc_hdr',
  'av1_hdr',
  'hevc_10bit',
  'av1_10bit'
]

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function numberOr(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

const EMPTY_STATE: NativeState = {
  configured: false,
  phase: 'unconfigured',
  windows: [],
  audioDevices: [],
  selected: null,
  error: null,
  warning: null,
  obsVersion: null,
  profile: null,
  collection: null,
  profiles: [],
  collections: [],
  activeProfile: null,
  activeCollection: null,
  engine: 'miniobs',
  whipUrl: '',
  gsrOptions: DEFAULT_GSR_OPTIONS
}

function defaultPaths(): BroadcastPaths {
  // OBS keeps its configuration under the platform app-data folder on every
  // OS; only the installation folder is Windows-specific (Program Files),
  // while Linux systems install OBS under /usr.
  const obsInstall =
    process.platform === 'win32'
      ? join(
          process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files',
          'obs-studio'
        )
      : '/usr'
  return {
    obsConfig: join(app.getPath('appData'), 'obs-studio'),
    obsInstall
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

export class BroadcastController {
  private readonly directory = join(app.getPath('userData'), 'miniobs')
  private readonly pathsFile = join(this.directory, 'paths.json')
  private readonly configFile = join(this.directory, 'config.json')
  private readonly gsr = new GsrController()
  private gsrStopping = false
  private worker: MiniObsWorker | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private closing = false
  private previewEnabled = false
  private state: BroadcastState = {
    ...EMPTY_STATE,
    supported:
      (process.platform === 'win32' && process.arch === 'x64') || gsrAvailable(),
    engine: gsrAvailable() ? 'gsr' : 'miniobs',
    paths: readPaths(this.pathsFile),
    whipUrl: this.readWhipUrl(),
    gsrOptions: this.readGsrOptions(),
    whepUrl: '',
    busy: false
  }

  constructor(
    private readonly broadcast: (state: BroadcastState) => void,
    private readonly broadcastPreview: (image: string | null) => void = () => undefined
  ) {}

  private readWhepUrl(): string {
    try {
      const { stream } = JSON.parse(readFileSync(this.configFile, 'utf8'))
      const url = new URL(stream.server)
      if (!/\/whip\/?$/i.test(url.pathname) || !['http:', 'https:'].includes(url.protocol))
        return ''
      url.pathname = url.pathname.replace(/\/whip\/?$/i, '/whep')
      url.username = ''
      url.password = ''
      url.search = ''
      url.hash = ''
      return url.toString()
    } catch {
      return ''
    }
  }

  private readWhipUrl(): string {
    try {
      const { stream } = JSON.parse(readFileSync(this.configFile, 'utf8'))
      return typeof stream?.server === 'string' ? stream.server : ''
    } catch {
      return ''
    }
  }

  private readGsrOptions(): GsrStreamOptions {
    try {
      const { stream } = JSON.parse(readFileSync(this.configFile, 'utf8'))
      const raw = stream && typeof stream === 'object' ? stream : {}
      const d = DEFAULT_GSR_OPTIONS
      return {
        fps: numberOr(raw.fps, d.fps, 1, 240),
        width: numberOr(raw.width, 0, 0, 16_384),
        height: numberOr(raw.height, 0, 0, 16_384),
        codec: pick(raw.codec, CODECS, d.codec),
        auth: stringOr(raw.auth, ''),
        bitrate: numberOr(raw.bitrate, d.bitrate, 0, 200_000),
        rateControl: pick(raw.rateControl, ['auto', 'qp', 'vbr', 'cbr'], d.rateControl),
        quality: pick(raw.quality, ['medium', 'high', 'very_high', 'ultra'], d.quality),
        frameMode: pick(raw.frameMode, ['cfr', 'vfr', 'content'], d.frameMode),
        keyintSeconds: numberOr(raw.keyintSeconds, d.keyintSeconds, 0.1, 60),
        tune: pick(raw.tune, ['performance', 'quality'], d.tune),
        encoder: pick(raw.encoder, ['gpu', 'cpu'], d.encoder),
        fallbackCpuEncoding: boolOr(raw.fallbackCpuEncoding, d.fallbackCpuEncoding),
        colorRange: pick(raw.colorRange, ['limited', 'full'], d.colorRange),
        pixelFormat: pick(raw.pixelFormat, ['yuv420', 'yuv444'], d.pixelFormat),
        cursor: boolOr(raw.cursor, d.cursor),
        audioInput: stringOr(raw.audioInput, d.audioInput),
        audioCodec: pick(raw.audioCodec, ['opus', 'aac', 'flac', 'mp3'], d.audioCodec),
        audioBitrate: numberOr(raw.audioBitrate, d.audioBitrate, 0, 1_000),
        lowPower: boolOr(raw.lowPower, d.lowPower),
        writeFirstFrameTs: boolOr(raw.writeFirstFrameTs, d.writeFirstFrameTs),
        excludeMetadata: boolOr(raw.excludeMetadata, d.excludeMetadata),
        restorePortalSession: boolOr(raw.restorePortalSession, d.restorePortalSession),
        ffmpegOpts: stringOr(raw.ffmpegOpts, ''),
        ffmpegVideoOpts: stringOr(raw.ffmpegVideoOpts, ''),
        ffmpegAudioOpts: stringOr(raw.ffmpegAudioOpts, '')
      }
    } catch {
      return DEFAULT_GSR_OPTIONS
    }
  }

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
    await this.request('import', { profile: command.profile, collection: command.collection })
    await this.closeWorker()
    this.update(EMPTY_STATE)
    try {
      await this.request('refresh')
      if (resume && this.state.selected) await this.request('start')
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
        if (resume && this.state.selected) await this.request('start')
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

  /**
   * Linux engine: GSR in portal mode. The source list comes from GSR itself,
   * the window is picked in the portal dialog, and the stream publishes to the
   * configured WHIP endpoint.
   */
  private async gsrCommand(command: BroadcastCommand): Promise<BroadcastState> {
    const task = this.queue.then(async () => {
      if (this.closing) return this.getState()
      this.update({ busy: true, error: null })
      try {
        switch (command.type) {
          case 'refresh': {
            const windows = listCaptureOptions()
            const audioDevices = listAudioDevices()
            const configured = Boolean(this.state.whipUrl)
            this.update({
              windows,
              audioDevices,
              configured,
              phase: configured ? 'ready' : 'unconfigured'
            })
            break
          }
          case 'gsrConfig': {
            const url = command.url.trim()
            if (!/^https?:\/\//i.test(url)) throw new Error('URL WHIP invalide')
            const options = command.options
            await mkdir(this.directory, { recursive: true })
            const temporary = this.configFile + '.tmp'
            await writeFile(
              temporary,
              JSON.stringify({ stream: { server: url, ...options } }),
              'utf8'
            )
            await rename(temporary, this.configFile)
            this.update({
              whipUrl: url,
              gsrOptions: options,
              configured: true,
              phase: 'ready'
            })
            break
          }
          case 'select':
            // Portal mode picks the window in the portal dialog; the selection
            // is only recorded so the UI can show the last chosen source.
            this.update({ selected: command.window })
            break
          case 'start': {
            if (!this.state.whipUrl) throw new Error('Renseignez une URL WHIP avant de diffuser.')
            this.gsrStopping = false
            this.update({ phase: 'connecting' })
            const tokenFile = join(app.getPath('home'), '.config/gpu-screen-recorder/restore_token')
            let retried = false
            const launch = (restore: boolean): void => {
              this.gsr.start(
                {
                  whipUrl: this.state.whipUrl,
                  options: restore
                    ? this.state.gsrOptions
                    : { ...this.state.gsrOptions, restorePortalSession: false },
                  source: this.state.selected || 'portal'
                },
                (code, lastError) => {
                  if (this.closing) return
                  if (this.gsrStopping) {
                    this.update({ phase: 'ready' })
                    return
                  }
                  // A cached portal session can go stale: GSR skips the dialog
                  // and its Start fails. Drop the token and ask once more.
                  if (restore && this.state.gsrOptions.restorePortalSession && !retried) {
                    retried = true
                    rmSync(tokenFile, { force: true })
                    this.update({ phase: 'connecting' })
                    launch(false)
                    return
                  }
                  this.update({
                    phase: 'error',
                    error: `GPU Screen Recorder arrêté (${code ?? 'signal'})${
                      lastError ? ` — ${lastError}` : ''
                    }`
                  })
                }
              )
            }
            launch(this.state.gsrOptions.restorePortalSession)
            // GSR streams until interrupted: a process still alive after the
            // portal handshake is broadcasting.
            setTimeout(() => {
              if (!this.closing && this.state.phase === 'connecting' && this.gsr.running) {
                this.update({ phase: 'live' })
              }
            }, 2_000)
            break
          }
          case 'stop': {
            if (!this.gsr.running) break
            this.gsrStopping = true
            this.update({ phase: 'stopping' })
            this.gsr.stop()
            break
          }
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

  command(command: BroadcastCommand): Promise<BroadcastState> {
    if (this.state.engine === 'gsr') return this.gsrCommand(command)
    const task = this.queue.then(async () => {
      if (!this.state.supported || this.closing) return this.getState()
      this.update({ busy: true, error: null })
      try {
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
    this.gsrStopping = true
    this.gsr.stop()
    await this.closeWorker()
    this.update({ ...EMPTY_STATE, busy: false })
  }
}
