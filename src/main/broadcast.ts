import { app } from 'electron'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { BroadcastCommand, BroadcastState, GsrStreamOptions } from '../shared/types'
import { GsrController, gsrAvailable, listAudioDevices, listCaptureOptions } from './gsr'

type NativeState = Omit<BroadcastState, 'supported' | 'busy' | 'whepUrl'>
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
  whipUrl: '',
  gsrOptions: DEFAULT_GSR_OPTIONS,
  recordProfiles: {}
}

export class BroadcastController {
  private readonly directory = join(app.getPath('userData'), 'miniobs')
  private readonly configFile = join(this.directory, 'config.json')
  private readonly gsr = new GsrController()
  private gsrStopping = false
  private queue: Promise<unknown> = Promise.resolve()
  private closing = false
  private state: BroadcastState = {
    ...EMPTY_STATE,
    supported: gsrAvailable(),
    whipUrl: this.readWhipUrl(),
    gsrOptions: this.readGsrOptions(),
    recordProfiles: this.readProfiles(),
    whepUrl: '',
    busy: false
  }

  constructor(private readonly broadcast: (state: BroadcastState) => void) {}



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
      return this.gsrOptionsFrom(stream)
    } catch {
      return DEFAULT_GSR_OPTIONS
    }
  }

  /** Named GSR configurations saved by the user, keyed by profile name. */
  private readProfiles(): Record<string, { url: string; options: GsrStreamOptions }> {
    try {
      const raw = JSON.parse(readFileSync(this.configFile, 'utf8'))
      const stored = raw?.profiles
      if (!stored || typeof stored !== 'object') return {}
      const out: Record<string, { url: string; options: GsrStreamOptions }> = {}
      for (const [name, entry] of Object.entries(stored as Record<string, unknown>)) {
        const record = entry as Record<string, unknown>
        if (typeof record?.url !== 'string') continue
        out[name] = { url: record.url, options: this.gsrOptionsFrom(record.options) }
      }
      return out
    } catch {
      return {}
    }
  }

  /** Persists the live stream config plus the saved profiles in one file. */
  private async writeConfig(
    url: string,
    options: GsrStreamOptions,
    profiles: Record<string, { url: string; options: GsrStreamOptions }>
  ): Promise<void> {
    await mkdir(this.directory, { recursive: true })
    const temporary = this.configFile + '.tmp'
    const body: Record<string, unknown> = { stream: { server: url, ...options } }
    if (Object.keys(profiles).length > 0) body['profiles'] = profiles
    await writeFile(temporary, JSON.stringify(body), 'utf8')
    await rename(temporary, this.configFile)
  }

  private gsrOptionsFrom(stream: unknown): GsrStreamOptions {
    const raw: Record<string, unknown> =
      stream && typeof stream === 'object' ? (stream as Record<string, unknown>) : {}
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
            await this.writeConfig(url, options, this.readProfiles())
            this.update({
              whipUrl: url,
              gsrOptions: options,
              configured: true,
              phase: 'ready'
            })
            break
          }
          case 'recordProfileSave': {
            const name = command.name.trim()
            if (!name) throw new Error('Nom de profil vide')
            if (!this.state.whipUrl)
              throw new Error('Renseignez une URL WHIP avant de sauver un profil')
            // The renderer sends what the fields show, so the profile never
            // depends on a prior gsrConfig round-trip.
            const url = command.url ?? this.state.whipUrl
            const options = command.options ?? this.state.gsrOptions
            const profiles = { ...this.state.recordProfiles, [name]: { url, options } }
            await this.writeConfig(url, options, profiles)
            this.update({ recordProfiles: profiles })
            break
          }
          case 'recordProfileLoad': {
            const profile = this.state.recordProfiles[command.name]
            if (!profile) throw new Error(`Profil inconnu : ${command.name}`)
            await this.writeConfig(profile.url, profile.options, this.state.recordProfiles)
            this.update({
              whipUrl: profile.url,
              gsrOptions: profile.options,
              configured: true,
              phase: 'ready'
            })
            break
          }
          case 'recordProfileDelete': {
            const profiles = { ...this.state.recordProfiles }
            delete profiles[command.name]
            await this.writeConfig(this.state.whipUrl, this.state.gsrOptions, profiles)
            this.update({ recordProfiles: profiles })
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
    return this.gsrCommand(command)
  }

  async shutdown(): Promise<void> {
    this.closing = true
    this.gsrStopping = true
    this.gsr.stop()
    this.update({ ...EMPTY_STATE, busy: false })
  }
}
