import type { BroadcastCommand, BroadcastState } from '../shared/types'
import type { BroadcastEngine } from './broadcast-engine'
import { MiniObsEngine } from './broadcast-miniobs'
import { GsrEngine } from './broadcast-gsr'

/** Selects the platform implementation behind the existing IPC interface. */
export class BroadcastController {
  private readonly engine: BroadcastEngine

  constructor(
    broadcast: (state: BroadcastState) => void,
    preview: (image: string | null) => void = () => undefined
  ) {
    this.engine =
      process.platform === 'linux'
        ? new GsrEngine(broadcast)
        : new MiniObsEngine(broadcast, preview)
  }

  getState(): BroadcastState {
    return this.engine.getState()
  }

  command(command: BroadcastCommand): Promise<BroadcastState> {
    return this.engine.command(command)
  }

  shutdown(): Promise<void> {
    return this.engine.shutdown()
  }
}
