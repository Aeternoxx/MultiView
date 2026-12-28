import { contextBridge, ipcRenderer } from 'electron'
import type { MultiviewApi } from '../shared/api'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: MultiviewApi = {
  getAppState: () => ipcRenderer.invoke('get-app-state'),
  setMainMinimumWidth: (width) => ipcRenderer.invoke('set-main-minimum-width', width),
  openStreamWindow: (stream) => ipcRenderer.invoke('open-stream-window', stream),
  openGridWindow: (streams) => ipcRenderer.invoke('open-grid-window', streams),
  gridWindowLaunch: (streams) => ipcRenderer.invoke('grid-window-launch', streams),
  gridWindowSplit: () => ipcRenderer.invoke('grid-window-split'),
  setMainFullscreen: (on) => ipcRenderer.invoke('set-main-fullscreen', on),
  updateGridWindow: (streams) => ipcRenderer.invoke('update-grid-window', streams),
  getGridWindowStreams: () => ipcRenderer.invoke('get-grid-window-streams'),
  closeGridWindow: (returnToApp) => ipcRenderer.invoke('close-grid-window', returnToApp),
  setGridWindowPinned: (pinned) => ipcRenderer.invoke('set-grid-window-pinned', pinned),
  toggleGridWindowFullscreen: () => ipcRenderer.invoke('toggle-grid-window-fullscreen'),
  gridWindowAction: (action) => ipcRenderer.invoke('grid-window-action', action),
  gridWindowFit: (size, exact) => ipcRenderer.invoke('grid-window-fit', size, exact),
  onGridWindowStreams: (callback) => subscribe('grid-window-streams', callback),
  onGridWindowClosed: (callback) => subscribe('grid-window-closed', callback),
  onGridWindowAction: (callback) => subscribe('grid-window-action', callback),
  closeStreamWindow: (id) => ipcRenderer.invoke('close-stream-window', id),
  returnToApp: (id) => ipcRenderer.invoke('return-stream-to-app', id),
  setStreamWindowAspectRatio: (id, ratio) =>
    ipcRenderer.invoke('set-stream-window-aspect-ratio', id, ratio),
  setStreamWindowPinned: (id, pinned) => ipcRenderer.invoke('set-stream-window-pinned', id, pinned),
  toggleStreamWindowFullscreen: (id) => ipcRenderer.invoke('toggle-stream-window-fullscreen', id),
  updateStreamAudio: (id, audio) => ipcRenderer.invoke('update-stream-audio', id, audio),
  updateStreamWindow: (update) => ipcRenderer.invoke('update-stream-window', update),
  forgetStreamLayout: (id) => ipcRenderer.invoke('forget-stream-layout', id),
  resetWindowLayout: () => ipcRenderer.invoke('reset-window-layout'),
  exportStreams: (streams) => ipcRenderer.invoke('export-streams', streams),
  importStreams: () => ipcRenderer.invoke('import-streams'),
  getUpdateState: () => ipcRenderer.invoke('get-update-state'),
  checkForUpdate: () => ipcRenderer.invoke('check-for-update'),
  setUpdateChannel: (channel) => ipcRenderer.invoke('set-update-channel', channel),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  openReleasePage: () => ipcRenderer.invoke('open-release-page'),
  kwinPinRegister: () => ipcRenderer.invoke('kwin-pin-register'),

  onUpdateState: (callback) => subscribe('update-state', callback),
  getBroadcastState: () => ipcRenderer.invoke('get-broadcast-state'),
  broadcastCommand: (command) => ipcRenderer.invoke('broadcast-command', command),
  chooseBroadcastFolder: (kind) => ipcRenderer.invoke('choose-broadcast-folder', kind),
  onBroadcastState: (callback) => subscribe('broadcast-state', callback),
  onBroadcastPreview: (callback) => subscribe('broadcast-preview', callback),
  onStreamWindowClosed: (callback) => subscribe('stream-window-closed', callback),
  onStreamWindowReturned: (callback) => subscribe('stream-window-returned', callback),
  onStreamAudioUpdated: (callback) => subscribe('stream-audio-updated', callback),
  onStreamWindowUpdated: (callback) => subscribe('stream-window-updated', callback),
  onStreamWindowHover: (callback) => subscribe('stream-window-hover', callback),
  onStreamWindowFullscreen: (callback) => subscribe('stream-window-fullscreen', callback),
  onStreamWindowPointerMode: (callback) => subscribe('stream-window-pointer-mode', callback)
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.api = api
}
