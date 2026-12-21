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

export type GridWindowKind = 'spectator' | 'live'
export type GridWindowTileSize = { width: number; height: number }

export type GridWindowStream = Stream & {
  audio: AudioState
  aspectRatio: number
  size?: GridWindowTileSize
  detached?: boolean
}

export type GridWindowAction =
  | { type: 'stop' | 'solo' | 'detach'; id: StreamId }
  | { type: 'ratio'; id: StreamId; ratio: number }
  | { type: 'resize'; id: StreamId; size: GridWindowTileSize }
  | { type: 'reorder'; id: StreamId; targetId: StreamId }
  | { type: 'fit'; size: GridWindowTileSize }
  | { type: 'reset' | 'stopAll' }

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
export type CaptureMode =
  'window' | 'any_fullscreen' | 'application_window' | 'application_fullscreen' | 'display'

export function isAutomaticCaptureMode(mode: CaptureMode | null): boolean {
  return mode === 'any_fullscreen' || mode === 'application_fullscreen'
}
export type ObsChoice = { id: string; label: string }
export type ObsCollection = ObsChoice & { scenes: ObsChoice[]; activeScene: string | null }

/** GSR stream options exposed in the Diffusion card (Linux engine). */
export type GsrStreamOptions = {
  fps: number
  /** 0 keeps the captured resolution. */
  width: number
  height: number
  codec:
    'h264' | 'hevc' | 'av1' | 'vp8' | 'vp9' | 'hevc_hdr' | 'av1_hdr' | 'hevc_10bit' | 'av1_10bit'
  /** WHIP publish key (bearer token), empty when the server needs none. */
  auth: string
  /** CBR video bitrate in kbps (-q). */
  bitrate: number
  rateControl: 'auto' | 'qp' | 'vbr' | 'cbr'
  /** Quality preset used by -q in QP/VBR modes. */
  quality: 'medium' | 'high' | 'very_high' | 'ultra'
  frameMode: 'cfr' | 'vfr' | 'content'
  /** Keyframe interval in seconds (-keyint). */
  keyintSeconds: number
  tune: 'performance' | 'quality'
  encoder: 'gpu' | 'cpu'
  fallbackCpuEncoding: boolean
  colorRange: 'limited' | 'full'
  pixelFormat: 'yuv420' | 'yuv444'
  cursor: boolean
  audioInput: string
  audioCodec: 'opus' | 'aac' | 'flac' | 'mp3'
  /** Audio bitrate in kbps, 0 = automatic. */
  audioBitrate: number
  lowPower: boolean
  writeFirstFrameTs: boolean
  excludeMetadata: boolean
  restorePortalSession: boolean
  ffmpegOpts: string
  ffmpegVideoOpts: string
  ffmpegAudioOpts: string
}

export type GsrProfile = {
  name: string
  url: string
  options: GsrStreamOptions
}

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
  /** Capture engine: the Windows MiniOBS worker or the Linux GSR portal. */
  engine: 'miniobs' | 'gsr'
  paths: BroadcastPaths
  busy: boolean
  configured: boolean
  phase: BroadcastPhase
  windows: CaptureWindow[]
  audioDevices: CaptureWindow[]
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
  /** WHIP endpoint the GSR stream publishes to (Linux engine only). */
  whipUrl: string
  gsrOptions: GsrStreamOptions
  gsrProfiles: GsrProfile[]
  activeGsrProfile: string | null
}

export type BroadcastCommand =
  | { type: 'refresh' | 'start' | 'stop' }
  | { type: 'import'; profile?: string; collection?: string; scene?: string }
  | { type: 'preview'; enabled: boolean }
  | { type: 'select'; window: string }
  | { type: 'mode'; mode: CaptureMode }
  | { type: 'override'; enabled: boolean }
  | { type: 'paths'; paths: BroadcastPaths }
  | { type: 'gsrConfig'; url: string; options: GsrStreamOptions }
  | { type: 'gsrProfileSave'; name: string; url: string; options: GsrStreamOptions }
  | { type: 'gsrProfileLoad'; name: string | null }
  | { type: 'gsrProfileDelete'; name: string }

export const STREAM_NAME_MAX_LENGTH = 80
