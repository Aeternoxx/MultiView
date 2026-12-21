import type {
  AppState,
  AudioState,
  BroadcastCommand,
  BroadcastPaths,
  BroadcastState,
  ImportedStreams,
  GridWindowAction,
  GridWindowKind,
  GridWindowStream,
  Stream,
  StreamWindowPayload,
  StreamWindowUpdate,
  UpdateChannel,
  UpdateState
} from './types'

export type StreamAudioUpdate = AudioState & { id: string }

export type MultiviewApi = {
  getAppState: () => Promise<AppState>
  setMainMinimumWidth: (width: number) => Promise<void>
  openStreamWindow: (stream: StreamWindowPayload) => Promise<void>
  openGridWindow: (kind: GridWindowKind, streams: GridWindowStream[]) => Promise<void>
  updateGridWindow: (kind: GridWindowKind, streams: GridWindowStream[]) => Promise<void>
  getGridWindowStreams: () => Promise<GridWindowStream[]>
  closeGridWindow: (kind: GridWindowKind, returnToApp: boolean) => Promise<void>
  setGridWindowPinned: (pinned: boolean) => Promise<void>
  toggleGridWindowFullscreen: () => Promise<void>
  gridWindowAction: (action: GridWindowAction) => Promise<void>
  onGridWindowStreams: (callback: (streams: GridWindowStream[]) => void) => () => void
  onGridWindowClosed: (
    callback: (event: { kind: GridWindowKind; returned: boolean }) => void
  ) => () => void
  onGridWindowAction: (
    callback: (event: { kind: GridWindowKind; action: GridWindowAction }) => void
  ) => () => void
  closeStreamWindow: (id: string) => Promise<void>
  returnToApp: (id: string) => Promise<void>
  setStreamWindowAspectRatio: (id: string, ratio: number) => Promise<void>
  setStreamWindowPinned: (id: string, pinned: boolean) => Promise<void>
  toggleStreamWindowFullscreen: (id: string) => Promise<void>
  updateStreamAudio: (id: string, audio: AudioState) => Promise<void>
  updateStreamWindow: (update: StreamWindowUpdate) => Promise<void>
  forgetStreamLayout: (id: string) => Promise<void>
  resetWindowLayout: () => Promise<void>
  exportStreams: (streams: Stream[]) => Promise<boolean>
  importStreams: () => Promise<ImportedStreams | null>
  getUpdateState: () => Promise<UpdateState | null>
  checkForUpdate: () => Promise<UpdateState | null>
  setUpdateChannel: (channel: UpdateChannel) => Promise<UpdateState | null>
  installUpdate: () => Promise<void>
  openReleasePage: () => Promise<void>
  onUpdateState: (callback: (state: UpdateState) => void) => () => void
  getBroadcastState: () => Promise<BroadcastState>
  broadcastCommand: (command: BroadcastCommand) => Promise<BroadcastState>
  chooseBroadcastFolder: (kind: keyof BroadcastPaths) => Promise<string | null>
  onBroadcastState: (callback: (state: BroadcastState) => void) => () => void
  onBroadcastPreview: (callback: (image: string | null) => void) => () => void
  onStreamWindowClosed: (callback: (id: string) => void) => () => void
  onStreamWindowReturned: (callback: (id: string) => void) => () => void
  onStreamAudioUpdated: (callback: (update: StreamAudioUpdate) => void) => () => void
  onStreamWindowUpdated: (callback: (update: StreamWindowUpdate) => void) => () => void
  onStreamWindowHover: (callback: (hovered: boolean) => void) => () => void
  onStreamWindowFullscreen: (callback: (fullscreen: boolean) => void) => () => void
  onStreamWindowPointerMode: (callback: (clickThrough: boolean) => void) => () => void
}
