export type StreamId = string

export type Stream = {
  id: StreamId
  name: string
  url: string
}

export type AudioState = {
  volume: number
  muted: boolean
}

export type StreamWindowPayload = {
  id: StreamId
  name: string
  url: string
  volume: number
  muted: boolean
  pinned?: boolean
}

/** A library edit pushed to an open miniature: name and/or url, always sanitized. */
export type StreamWindowUpdate = {
  id: StreamId
  name?: string
  url?: string
}

export type ImportedStreams = {
  streams: Stream[]
  skipped: number
}

export type AppState = {
  version: string
}

export type UpdateChannel = 'stable' | 'beta'

/** Where the auto-updater currently is; drives the footer pill. */
export type UpdatePhase = 'idle' | 'available' | 'downloading' | 'ready' | 'error'

export type UpdateState = {
  channel: UpdateChannel
  checking: boolean
  phase: UpdatePhase
  /** Published version, without the leading `v` (for example `1.2.5`). */
  version: string
  /** Download progress in percent, `0` while nothing moves. */
  percent: number
  /** Release page: the way out whenever the updater cannot do the install. */
  releaseUrl: string
  /** Why the last attempt failed, shown in the pill tooltip only. */
  error: string | null
}

export type BroadcastPaths = {
  obsConfig: string
  obsInstall: string
}

export type CaptureWindow = { label: string; value: string }
export type CaptureMode = 'window' | 'any_fullscreen'
export type ObsChoice = { id: string; label: string }
export type ObsCollection = ObsChoice & { scenes: ObsChoice[]; activeScene: string | null }

export type BroadcastPhase =
  | 'unconfigured'
  | 'ready'
  | 'connecting'
  | 'waiting-capture'
  | 'live'
  | 'reconnecting'
  | 'stopping'
  | 'error'

export type BroadcastState = {
  supported: boolean
  paths: BroadcastPaths
  busy: boolean
  configured: boolean
  phase: BroadcastPhase
  windows: CaptureWindow[]
  selected: string | null
  captureMode: CaptureMode | null
  captureOverride: boolean
  error: string | null
  warning: string | null
  obsVersion: string | null
  profile: string | null
  collection: string | null
  scene: string | null
  sceneName: string | null
  profiles: ObsChoice[]
  collections: ObsCollection[]
  activeProfile: string | null
  activeCollection: string | null
  whepUrl: string
}

export type BroadcastCommand =
  | { type: 'refresh' | 'start' | 'stop' }
  | { type: 'import'; profile?: string; collection?: string; scene?: string }
  | { type: 'preview'; enabled: boolean }
  | { type: 'select'; window: string }
  | { type: 'mode'; mode: CaptureMode }
  | { type: 'override'; enabled: boolean }
  | { type: 'paths'; paths: BroadcastPaths }

export const STREAM_NAME_MAX_LENGTH = 80
