import { DEFAULT_GSR_OPTIONS } from '../shared/gsrOptions'
import type { BroadcastCommand, BroadcastState } from '../shared/types'

export const EMPTY_STATE = {
  configured: false,
  phase: 'unconfigured',
  windows: [],
  audioDevices: [],
  selected: null,
  captureMode: null,
  captureOverride: false,
  error: null,
  warning: null,
  obsVersion: null,
  profile: null,
  collection: null,
  scene: null,
  sceneName: null,
  profiles: [],
  collections: [],
  activeProfile: null,
  activeCollection: null,
  whepUrl: '',
  whipUrl: '',
  gsrOptions: DEFAULT_GSR_OPTIONS,
  gsrProfiles: [],
  activeGsrProfile: null
} satisfies Partial<BroadcastState>

const ACTIVE_PHASES: BroadcastState['phase'][] = [
  'connecting',
  'waiting-capture',
  'live',
  'reconnecting',
  'stopping'
]

export function whepFromWhip(value: string): string {
  try {
    const url = new URL(value)
    if (!/\/whip\/?$/i.test(url.pathname) || !['http:', 'https:'].includes(url.protocol)) return ''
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

/** Serializes commands, publishes state and owns the common engine lifecycle. */
export abstract class BroadcastEngine {
  private queue: Promise<unknown> = Promise.resolve()
  protected closing = false

  constructor(
    protected state: BroadcastState,
    private readonly broadcast: (state: BroadcastState) => void
  ) {}

  getState(): BroadcastState {
    return { ...this.state }
  }

  protected update(patch: Partial<BroadcastState>): void {
    this.state = { ...this.state, ...patch }
    this.broadcast(this.getState())
  }

  protected isActive(): boolean {
    return ACTIVE_PHASES.includes(this.state.phase)
  }

  command(command: BroadcastCommand): Promise<BroadcastState> {
    const task = this.queue.then(async () => {
      if (!this.state.supported || this.closing) return this.getState()
      this.update({ busy: true, error: null })
      try {
        await this.handle(command)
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

  protected abstract handle(command: BroadcastCommand): Promise<void>
  protected abstract close(): Promise<void>

  async shutdown(): Promise<void> {
    this.closing = true
    await this.close()
  }
}
