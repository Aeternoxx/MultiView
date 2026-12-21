import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BroadcastCommand, BroadcastState } from '../shared/types'
import { normalizeGsrOptions } from '../shared/gsrOptions'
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

function readConfiguration(
  directory: string
): Pick<BroadcastState, 'whipUrl' | 'gsrOptions' | 'selected'> {
  // Migrate the original Linux branch's MiniOBS-named configuration on next save.
  for (const file of [
    join(directory, 'gsr', 'config.json'),
    join(directory, 'miniobs', 'config.json')
  ]) {
    try {
      const { stream, source } = JSON.parse(readFileSync(file, 'utf8'))
      const whipUrl = validWhipUrl(stream?.server)
      if (whipUrl)
        return {
          whipUrl,
          gsrOptions: normalizeGsrOptions(stream),
          selected: typeof source === 'string' ? source : defaultSource()
        }
    } catch {
      /* Missing or invalid configuration. */
    }
  }
  return { whipUrl: '', gsrOptions: normalizeGsrOptions(null), selected: defaultSource() }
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

  private async save(
    url: string,
    options: BroadcastState['gsrOptions'],
    source: string
  ): Promise<void> {
    const normalized = validWhipUrl(url)
    if (!normalized) throw new Error('Invalid WHIP URL')
    const config = join(this.directory, 'config.json')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    await writeFile(
      config + '.tmp',
      JSON.stringify({ stream: { ...options, server: normalized }, source }),
      { encoding: 'utf8', mode: 0o600 }
    )
    await rename(config + '.tmp', config)
    this.update({
      whipUrl: normalized,
      whepUrl: whepFromWhip(normalized),
      gsrOptions: options,
      selected: source,
      configured: true,
      phase: 'ready',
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
        await this.save(
          command.url,
          normalizeGsrOptions(command.options),
          this.state.selected || defaultSource()
        )
        break
      case 'select':
        if (this.isActive()) throw new Error('Stop broadcasting before selecting a source')
        if (!this.state.windows.some((window) => window.value === command.window))
          throw new Error('Invalid capture source')
        if (this.state.configured)
          await this.save(this.state.whipUrl, this.state.gsrOptions, command.window)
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
