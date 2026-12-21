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
  openSpectatorWindow: (streams) => ipcRenderer.invoke('open-spectator-window', streams),
  updateSpectatorWindow: (streams) => ipcRenderer.invoke('update-spectator-window', streams),
  getSpectatorWindowStreams: () => ipcRenderer.invoke('get-spectator-window-streams'),
  closeSpectatorWindow: (returnToApp) => ipcRenderer.invoke('close-spectator-window', returnToApp),
  setSpectatorWindowPinned: (pinned) => ipcRenderer.invoke('set-spectator-window-pinned', pinned),
  toggleSpectatorWindowFullscreen: () => ipcRenderer.invoke('toggle-spectator-window-fullscreen'),
  spectatorWindowAction: (action) => ipcRenderer.invoke('spectator-window-action', action),
  onSpectatorWindowStreams: (callback) => subscribe('spectator-window-streams', callback),
  onSpectatorWindowClosed: (callback) => subscribe('spectator-window-closed', callback),
  onSpectatorWindowAction: (callback) => subscribe('spectator-window-action', callback),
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
