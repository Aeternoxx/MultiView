import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BroadcastCommand, BroadcastState, GsrProfile } from '../shared/types'
import { DEFAULT_GSR_OPTIONS, normalizeGsrOptions } from '../shared/gsrOptions'
import { probeWhepSignaling } from '../shared/whepProbe'
import { BroadcastEngine, EMPTY_STATE, whepFromWhip } from './broadcast-engine'
import { GsrController, gsrAvailable, listAudioDevices, listCaptureOptions } from './gsr'

function validWhipUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  try {
    const parsed = new URL(value.trim())
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : ''
  } catch {
    return ''
  }
}

function defaultSource(): string {
  return process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY
    ? 'portal'
    : 'screen'
}

type GsrConfiguration = Pick<
  BroadcastState,
  'whipUrl' | 'gsrOptions' | 'selected' | 'gsrProfiles' | 'activeGsrProfile'
>

type StoredConfiguration = {
  stream?: { server?: unknown }
  source?: unknown
  profiles?: unknown
  activeProfile?: unknown
}

function readConfig(file: string): StoredConfiguration {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as StoredConfiguration) : {}
  } catch {
    return {}
  }
}

function readProfiles(value: unknown): GsrProfile[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const profiles = new Map<string, GsrProfile>()
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const name = key.trim()
    if (!name || !entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const url = validWhipUrl(record.url)
    if (!url) continue
    profiles.set(name, { name, url, options: normalizeGsrOptions(record.options) })
  }
  return [...profiles.values()]
}

function readConfiguration(directory: string): GsrConfiguration {
  const current = readConfig(join(directory, 'gsr', 'config.json'))
  // The Linux branch originally stored GSR settings in a MiniOBS-named directory.
  // The legacy file is only a migration source: once a gsr config exists (even
  // with an empty URL, e.g. after choosing "no profile"), it wins.
  const legacy = readConfig(join(directory, 'miniobs', 'config.json'))
  const config = Object.hasOwn(current, 'stream') ? current : legacy
  const profileConfig = Object.hasOwn(current, 'profiles') ? current : legacy
  const gsrProfiles = readProfiles(profileConfig.profiles)
  const activeGsrProfile =
    gsrProfiles.find((profile) => profile.name === profileConfig.activeProfile)?.name ?? null
  return {
    whipUrl: validWhipUrl(config.stream?.server),
    gsrOptions: normalizeGsrOptions(config.stream),
    selected: typeof config.source === 'string' ? config.source : defaultSource(),
    gsrProfiles,
    activeGsrProfile
  }
}

export class GsrEngine extends BroadcastEngine {
  private readonly directory = join(app.getPath('userData'), 'gsr')
  private readonly gsr = new GsrController()
  private confirmation: AbortController | null = null
  private stopping = false

  constructor(broadcast: (state: BroadcastState) => void) {
    const configuration = readConfiguration(app.getPath('userData'))
    const supported = gsrAvailable()
    super(
      {
        ...EMPTY_STATE,
        busy: false,
        ...configuration,
        engine: 'gsr',
        supported,
        paths: { obsConfig: '', obsInstall: '' },
        configured: Boolean(configuration.whipUrl),
        phase: configuration.whipUrl ? 'ready' : 'unconfigured',
        whepUrl: whepFromWhip(configuration.whipUrl)
      },
      broadcast
    )
  }

  private async save(patch: Partial<GsrConfiguration>): Promise<void> {
    const configuration: GsrConfiguration = {
      whipUrl: this.state.whipUrl,
      gsrOptions: this.state.gsrOptions,
      selected: this.state.selected,
      gsrProfiles: this.state.gsrProfiles,
      activeGsrProfile: this.state.activeGsrProfile,
      ...patch
    }
    const whipUrl = validWhipUrl(configuration.whipUrl)
    if (patch.whipUrl !== undefined && patch.whipUrl !== '' && !whipUrl)
      throw new Error('Invalid WHIP URL')
    const source = configuration.selected || defaultSource()
    const config = join(this.directory, 'config.json')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await writeFile(
      config + '.tmp',
      JSON.stringify({
        stream: { ...configuration.gsrOptions, server: whipUrl },
        source,
        profiles: Object.fromEntries(
          configuration.gsrProfiles.map(({ name, url, options }) => [name, { url, options }])
        ),
        activeProfile: configuration.activeGsrProfile
      }),
      { encoding: 'utf8', mode: 0o600 }
    )
    await rename(config + '.tmp', config)
    this.update({
      ...configuration,
      whipUrl,
      whepUrl: whepFromWhip(whipUrl),
      selected: source,
      configured: Boolean(whipUrl),
      phase: whipUrl ? 'ready' : 'unconfigured',
      warning: null
    })
  }

  private async verifyPublication(controller: AbortController): Promise<void> {
    const url = this.state.whepUrl
    if (!url) {
      this.update({
        warning: 'The WHIP endpoint has no corresponding WHEP URL. Publication cannot be verified.'
      })
      return
    }
    let checked = 0
    while (!controller.signal.aborted && this.gsr.running && !this.closing) {
      const published = await probeWhepSignaling(url, controller.signal)
      if (controller.signal.aborted || this.closing || !this.gsr.running) return
      if (published) {
        this.update({ phase: 'live', warning: null })
        return
      }
      if (++checked === 5)
        this.update({
          warning: 'Waiting for WHEP confirmation. Check the capture and WHIP endpoint.'
        })
      await new Promise<void>((resolve) => setTimeout(resolve, 2_000))
    }
  }

  private async start(): Promise<void> {
    if (this.isActive() || this.gsr.running) return
    if (!this.state.whipUrl) throw new Error('Configure a WHIP URL before broadcasting')
    const controller = new AbortController()
    this.confirmation = controller
    this.stopping = false
    this.update({ phase: 'connecting', warning: null })
    // Avoid claiming a pre-existing remote stream as our own publication.
    const alreadyPublished =
      this.state.whepUrl && (await probeWhepSignaling(this.state.whepUrl, controller.signal))
    if (controller.signal.aborted || this.closing) return
    if (alreadyPublished)
      this.update({
        warning:
          'A stream is already present at the WHEP endpoint. Publication cannot be attributed to GPU Screen Recorder.'
      })
    const source = this.state.selected || defaultSource()
    const launch = (restore: boolean): void => {
      this.gsr.start(
        {
          whipUrl: this.state.whipUrl,
          source,
          options: { ...this.state.gsrOptions, restorePortalSession: restore }
        },
        (result) => {
          if (this.closing || this.stopping) return
          if (restore && result.portalFailure) {
            this.update({ phase: 'connecting' })
            try {
              launch(false)
            } catch (error) {
              controller.abort()
              this.update({
                phase: 'error',
                error: error instanceof Error ? error.message : String(error)
              })
            }
            return
          }
          controller.abort()
          this.update({
            phase: 'error',
            error: `GPU Screen Recorder stopped (${result.code ?? 'signal'})${result.error ? `: ${result.error}` : ''}`
          })
        }
      )
    }
    try {
      launch(source === 'portal' && this.state.gsrOptions.restorePortalSession)
    } catch {
      controller.abort()
      this.update({ phase: 'error', error: 'Unable to start GPU Screen Recorder' })
      return
    }
    if (!alreadyPublished) void this.verifyPublication(controller)
  }

  private async stop(): Promise<void> {
    this.stopping = true
    this.confirmation?.abort()
    this.confirmation = null
    this.update({ phase: 'stopping' })
    await this.gsr.stop()
    if (!this.closing)
      this.update({ phase: this.state.configured ? 'ready' : 'unconfigured', warning: null })
  }

  protected async handle(command: BroadcastCommand): Promise<void> {
    switch (command.type) {
      case 'refresh': {
        if (this.isActive()) return
        const [windows, audioDevices] = await Promise.all([
          listCaptureOptions(),
          listAudioDevices()
        ])
        const fallback = defaultSource()
        if (!windows.some((window) => window.value === fallback)) {
          windows.unshift({ label: fallback === 'portal' ? 'Portal' : 'Screen', value: fallback })
        }
        const selected = windows.some((window) => window.value === this.state.selected)
          ? this.state.selected
          : fallback
        this.update({ windows, audioDevices, selected })
        break
      }
      case 'gsrConfig':
        if (this.isActive()) throw new Error('Stop broadcasting before changing settings')
        await this.save({ whipUrl: command.url, gsrOptions: normalizeGsrOptions(command.options) })
        break
      case 'gsrProfileSave': {
        if (this.isActive()) throw new Error('Stop broadcasting before changing profiles')
        const name = command.name.trim()
        const url = validWhipUrl(command.url)
        if (!name) throw new Error('Profile name is empty')
        if (!url) throw new Error('Invalid WHIP URL')
        const options = normalizeGsrOptions(command.options)
        const profile = { name, url, options }
        const profiles = this.state.gsrProfiles.some((entry) => entry.name === name)
          ? this.state.gsrProfiles.map((entry) => (entry.name === name ? profile : entry))
          : [...this.state.gsrProfiles, profile]
        await this.save({
          whipUrl: url,
          gsrOptions: options,
          gsrProfiles: profiles,
          activeGsrProfile: name
        })
        break
      }
      case 'gsrProfileLoad': {
        if (this.isActive()) throw new Error('Stop broadcasting before changing profiles')
        if (command.name === null) {
          // Choosing "no profile" drops the selection and restores the default
          // parameters, so the fields never keep a profile's values hidden
          // behind an empty dropdown.
          await this.save({
            activeGsrProfile: null,
            whipUrl: '',
            gsrOptions: { ...DEFAULT_GSR_OPTIONS }
          })
          break
        }
        const profile = this.state.gsrProfiles.find((entry) => entry.name === command.name)
        if (!profile) throw new Error('Unknown GSR profile')
        await this.save({
          whipUrl: profile.url,
          gsrOptions: profile.options,
          activeGsrProfile: profile.name
        })
        break
      }
      case 'gsrProfileDelete': {
        if (this.isActive()) throw new Error('Stop broadcasting before changing profiles')
        const profiles = this.state.gsrProfiles.filter((entry) => entry.name !== command.name)
        if (profiles.length === this.state.gsrProfiles.length)
          throw new Error('Unknown GSR profile')
        await this.save({
          gsrProfiles: profiles,
          activeGsrProfile:
            this.state.activeGsrProfile === command.name ? null : this.state.activeGsrProfile
        })
        break
      }
      case 'select':
        if (this.isActive()) throw new Error('Stop broadcasting before selecting a source')
        if (!this.state.windows.some((window) => window.value === command.window))
          throw new Error('Invalid capture source')
        if (this.state.configured) await this.save({ selected: command.window })
        else this.update({ selected: command.window })
        break
      case 'start':
        await this.start()
        break
      case 'stop':
        await this.stop()
        break
      default:
        throw new Error('This command requires MiniOBS on Windows')
    }
  }

  protected async close(): Promise<void> {
    await this.stop()
    this.update({
      phase: this.state.configured ? 'ready' : 'unconfigured',
      busy: false,
      warning: null
    })
  }
}
