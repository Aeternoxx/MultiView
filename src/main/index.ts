import { app, dialog, ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { readFile, writeFile } from 'fs/promises'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import { STREAM_NAME_MAX_LENGTH } from '../shared/types'
import type {
  AudioState,
  BroadcastCommand,
  ImportedStreams,
  GridWindowStream,
  GridWindowAction,
  GridWindowTileSize,
  Stream,
  StreamWindowPayload,
  StreamWindowUpdate
} from '../shared/types'
import { BroadcastController } from './broadcast'
import { initKwinPin, registerKwinPin, startKwinPinProbe, startKwinPinWatcher } from './kwin-pin'
import { relaxFetchMetadata } from './network'
import { flushSettings, resetLayout } from './settings'
import {
  checkForUpdate,
  getUpdateState,
  initAutoUpdater,
  installUpdate,
  openReleasePage,
  setUpdateChannel,
  stopAutoUpdater
} from './updater'
import {
  closeAllStreamWindows,
  closeGridWindow,
  closeStreamWindow,
  createMainWindow,
  forgetStreamLayout,
  getMainWindow,
  getGridWindowStreams,
  isKnownSender,
  isGridWindowSender,
  openGridWindow,
  onKwinKeepChanged,
  openStreamWindow,
  returnStreamToApp,
  sendToMain,
  setMainMinimumWidth,
  setStreamAspectRatio,
  setStreamPinned,
  setGridWindowPinned,
  toggleGridWindowFullscreen,
  fitGridWindow,
  launchGridWindow,
  splitGridToWindows,
  toggleStreamFullscreen,
  updateGridWindow,
  updateStreamWindow
} from './windows'

// Chromium disables VA-API on NVIDIA GPUs by default (crash guard). The flag
// re-enables it so H265-only streams decode through nvidia_drv_video.so on
// Linux; the feature only applies to NVIDIA GPUs, so it is a no-op elsewhere.
if (process.platform === 'linux') {
  const features = app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean)
  if (!features.includes('VaapiOnNvidiaGPUs')) {
    app.commandLine.appendSwitch('enable-features', [...features, 'VaapiOnNvidiaGPUs'].join(','))
  }
}

const APP_USER_MODEL_ID = 'com.aeternoxx.multiview'
let broadcaster: BroadcastController | null = null
let broadcastShutdown: Promise<void> | null = null
let broadcastQuitPending = false

function getBroadcaster(): BroadcastController {
  broadcaster ??= new BroadcastController(
    (state) => sendToMain('broadcast-state', state),
    (image) => sendToMain('broadcast-preview', image)
  )
  return broadcaster
}

async function shutdownBroadcast(): Promise<void> {
  if (broadcastShutdown) return broadcastShutdown
  const current = broadcaster
  if (!current) return
  broadcastShutdown = current.shutdown().finally(() => {
    if (broadcaster === current) broadcaster = null
    broadcastShutdown = null
  })
  await broadcastShutdown
}

function isBroadcastCommand(value: unknown): value is BroadcastCommand {
  if (!value || typeof value !== 'object') return false
  const command = value as Record<string, unknown>
  switch (command.type) {
    case 'refresh':
    case 'start':
    case 'stop':
      return true
    case 'import':
      return (
        (command.profile === undefined || typeof command.profile === 'string') &&
        (command.collection === undefined || typeof command.collection === 'string') &&
        (command.scene === undefined || typeof command.scene === 'string')
      )
    case 'preview':
    case 'override':
      return typeof command.enabled === 'boolean'
    case 'select':
      return typeof command.window === 'string'
    case 'mode':
      return (
        typeof command.mode === 'string' &&
        [
          'window',
          'any_fullscreen',
          'application_window',
          'application_fullscreen',
          'display'
        ].includes(command.mode)
      )
    case 'paths': {
      if (!command.paths || typeof command.paths !== 'object') return false
      const paths = command.paths as Record<string, unknown>
      return typeof paths.obsConfig === 'string' && typeof paths.obsInstall === 'string'
    }
    case 'gsrConfig':
      return (
        typeof command.url === 'string' && !!command.options && typeof command.options === 'object'
      )
    case 'gsrProfileSave':
      return (
        typeof command.name === 'string' &&
        typeof command.url === 'string' &&
        !!command.options &&
        typeof command.options === 'object'
      )
    case 'gsrProfileLoad':
      return typeof command.name === 'string' || command.name === null
    case 'gsrProfileDelete':
      return typeof command.name === 'string'
    default:
      return false
  }
}

function sanitizeName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const name = value.replace(/\s+/g, ' ').trim()
  return name ? name.slice(0, STREAM_NAME_MAX_LENGTH) : fallback
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false

  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function gridTileSize(value: unknown): GridWindowTileSize | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { width, height } = value as Record<string, unknown>
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  )
    return undefined
  return { width, height }
}

function sanitizeGridStreams(value: unknown): GridWindowStream[] | null {
  if (!Array.isArray(value)) return null
  const streams: GridWindowStream[] = []
  const ids = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') return null
    const stream = item as Record<string, unknown>
    if (typeof stream.id !== 'string' || !stream.id || ids.has(stream.id) || !isHttpUrl(stream.url))
      return null
    const audio = stream.audio as Partial<AudioState> | undefined
    ids.add(stream.id)
    streams.push({
      id: stream.id,
      name: sanitizeName(stream.name, `Flux ${streams.length + 1}`),
      url: stream.url,
      audio: {
        volume:
          typeof audio?.volume === 'number' && Number.isFinite(audio.volume)
            ? Math.min(100, Math.max(0, audio.volume))
            : 70,
        muted: audio?.muted !== false
      },
      size: gridTileSize(stream.size),
      detached: stream.detached === true,
      aspectRatio:
        typeof stream.aspectRatio === 'number' &&
        Number.isFinite(stream.aspectRatio) &&
        stream.aspectRatio > 0
          ? stream.aspectRatio
          : 16 / 9
    })
  }
  return streams
}

function sanitizeImportedStreams(value: unknown): ImportedStreams {
  const rawList = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as { streams?: unknown }).streams)
      ? ((value as { streams: unknown[] }).streams as unknown[])
      : []

  const streams: Stream[] = []
  const seenUrls = new Set<string>()
  const seenIds = new Set<string>()
  let skipped = 0

  for (const item of rawList) {
    if (!item || typeof item !== 'object') {
      skipped += 1
      continue
    }

    const candidate = item as Record<string, unknown>
    const url = typeof candidate.url === 'string' ? candidate.url.trim() : ''

    if (!isHttpUrl(url) || seenUrls.has(url)) {
      skipped += 1
      continue
    }

    let id = typeof candidate.id === 'string' && candidate.id ? candidate.id : randomUUID()
    if (seenIds.has(id)) id = randomUUID()

    seenUrls.add(url)
    seenIds.add(id)
    streams.push({ id, name: sanitizeName(candidate.name, `Flux ${streams.length + 1}`), url })
  }

  return { streams, skipped }
}

async function exportStreams(streams: unknown): Promise<boolean> {
  const { streams: safeStreams } = sanitizeImportedStreams(streams)
  const window = getMainWindow()
  const options: Electron.SaveDialogOptions = {
    title: 'Exporter les flux — MultiView',
    defaultPath: 'multiview-streams.json',
    filters: [{ name: 'JSON', extensions: ['json'] }]
  }

  const result = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options)

  if (result.canceled || !result.filePath) return false

  try {
    await writeFile(
      result.filePath,
      JSON.stringify(
        { version: 1, exportedAt: new Date().toISOString(), streams: safeStreams },
        null,
        2
      ),
      'utf8'
    )
    return true
  } catch (error) {
    console.error('[MultiView] Unable to export streams:', error)
    return false
  }
}

async function importStreams(): Promise<ImportedStreams | null> {
  const window = getMainWindow()
  const options: Electron.OpenDialogOptions = {
    title: 'Importer des flux — MultiView',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  }

  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)

  const filePath = result.filePaths[0]
  if (result.canceled || !filePath) return null

  try {
    const parsed: unknown = JSON.parse(await readFile(filePath, 'utf8'))
    return sanitizeImportedStreams(parsed)
  } catch (error) {
    console.error('[MultiView] Unable to import streams:', error)
    return { streams: [], skipped: 1 }
  }
}

function registerIpcHandlers(): void {
  // Every command only accepts senders coming from one of the app's own
  // windows (main or a miniature), so a compromised renderer cannot drive
  // windows, settings or the updater it does not own.
  // Signature alignée sur ipcMain.handle (Electron 44 n'exporte pas de type
  // nommé pour le listener) : les any[] sont nécessaires à la variance.
  const handle = (
    channel: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listener: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown
  ): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isKnownSender(event.sender.id)) return
      return listener(event, ...args)
    })
  }

  handle('get-app-state', () => ({
    version: app.getVersion()
  }))

  handle('set-main-minimum-width', (_event, width: unknown) => {
    if (typeof width === 'number') setMainMinimumWidth(width)
  })

  handle('open-stream-window', (_event, payload: StreamWindowPayload) => {
    openStreamWindow(payload)
  })

  handle('open-grid-window', (event, payload: unknown) => {
    if (event.sender.id !== getMainWindow()?.webContents.id) return
    const streams = sanitizeGridStreams(payload)
    if (!streams?.length) throw new Error('invalid-grid-streams')
    openGridWindow(streams)
  })

  handle('grid-window-launch', (event, payload: unknown) => {
    if (event.sender.id !== getMainWindow()?.webContents.id) return
    const streams = sanitizeGridStreams(payload)
    if (!streams?.length) throw new Error('invalid-grid-streams')
    launchGridWindow(streams)
  })

  handle('grid-window-split', (event) => {
    if (!isGridWindowSender(event.sender.id)) return
    splitGridToWindows()
  })

  handle('set-main-fullscreen', (_event, on: unknown) => {
    const main = getMainWindow()
    if (main && !main.isDestroyed()) main.setFullScreen(on === true)
  })

  handle('update-grid-window', (event, payload: unknown) => {
    if (event.sender.id !== getMainWindow()?.webContents.id) return
    const streams = sanitizeGridStreams(payload)
    if (streams) updateGridWindow(streams)
  })

  handle('get-grid-window-streams', (event) => {
    return isGridWindowSender(event.sender.id) ? getGridWindowStreams() : []
  })

  handle('close-grid-window', (event, returnToApp: unknown) => {
    if (isGridWindowSender(event.sender.id) || event.sender.id === getMainWindow()?.webContents.id)
      closeGridWindow(returnToApp === true)
  })

  handle('set-grid-window-pinned', (event, pinned: unknown) => {
    if (isGridWindowSender(event.sender.id) && typeof pinned === 'boolean')
      setGridWindowPinned(pinned)
  })

  handle('toggle-grid-window-fullscreen', (event) => {
    if (isGridWindowSender(event.sender.id)) toggleGridWindowFullscreen()
  })

  handle('grid-window-action', (event, action: unknown) => {
    if (!isGridWindowSender(event.sender.id) || !action || typeof action !== 'object') return
    const { id, type, ratio, size, targetId } = action as Record<string, unknown>
    let update: GridWindowAction
    const dimensions = gridTileSize(size)
    if (type === 'reset' || type === 'stopAll') update = { type }
    else if (type === 'fit' && dimensions) update = { type, size: dimensions }
    else {
      const streams = getGridWindowStreams()
      if (typeof id !== 'string' || !streams.some((stream) => stream.id === id)) return
      if (type === 'stop' || type === 'solo' || type === 'detach') update = { id, type }
      else if (type === 'ratio' && typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0)
        update = { id, type, ratio }
      else if (type === 'resize' && dimensions) update = { id, type, size: dimensions }
      else if (
        type === 'reorder' &&
        typeof targetId === 'string' &&
        streams.some((stream) => stream.id === targetId)
      )
        update = { id, type, targetId }
      else return
    }
    sendToMain('grid-window-action', update)
  })

  // The grid reports the window size its content needs; main grows the window
  // only when scrollbars would appear.
  handle('grid-window-fit', (event, size: unknown, exact: unknown) => {
    if (!isGridWindowSender(event.sender.id) || !size || typeof size !== 'object') return
    const { width, height } = size as Record<string, unknown>
    if (typeof width !== 'number' || typeof height !== 'number') return
    fitGridWindow({ width, height }, exact === true)
  })

  handle('close-stream-window', (_event, id: unknown) => {
    if (typeof id === 'string') closeStreamWindow(id)
  })

  handle('return-stream-to-app', (_event, id: unknown) => {
    if (typeof id === 'string') returnStreamToApp(id)
  })

  handle('set-stream-window-aspect-ratio', (_event, id: unknown, ratio: unknown) => {
    if (typeof id === 'string' && typeof ratio === 'number') setStreamAspectRatio(id, ratio)
  })

  handle('set-stream-window-pinned', (_event, id: unknown, pinned: unknown) => {
    if (typeof id === 'string' && typeof pinned === 'boolean') setStreamPinned(id, pinned)
  })

  handle('toggle-stream-window-fullscreen', (_event, id: unknown) => {
    if (typeof id === 'string') toggleStreamFullscreen(id)
  })

  handle('update-stream-audio', (_event, id: unknown, audio: AudioState) => {
    if (typeof id !== 'string' || !audio || typeof audio !== 'object') return

    const volume = Number(audio.volume)
    if (!Number.isFinite(volume)) return

    sendToMain('stream-audio-updated', {
      id,
      volume: Math.min(100, Math.max(0, volume)),
      muted: audio.muted === true
    })
  })

  handle('update-stream-window', (_event, update: unknown) => {
    if (!update || typeof update !== 'object') return

    const payload = update as Record<string, unknown>
    if (typeof payload.id !== 'string') return

    const name =
      typeof payload.name === 'string'
        ? payload.name.replace(/\s+/g, ' ').trim().slice(0, STREAM_NAME_MAX_LENGTH)
        : ''
    const url = typeof payload.url === 'string' ? payload.url.trim() : ''

    const patch: StreamWindowUpdate = { id: payload.id }
    if (name) patch.name = name
    if (isHttpUrl(url)) patch.url = url

    if (patch.name || patch.url) updateStreamWindow(patch)
  })

  handle('forget-stream-layout', (_event, id: unknown) => {
    if (typeof id === 'string') forgetStreamLayout(id)
  })

  handle('reset-window-layout', () => {
    resetLayout()
  })

  handle('export-streams', (_event, streams: unknown) => exportStreams(streams))

  handle('import-streams', () => importStreams())

  handle('check-for-update', () => checkForUpdate())
  handle('get-update-state', () => getUpdateState())

  handle('get-broadcast-state', (event) => {
    if (event.sender.id === getMainWindow()?.webContents.id) return getBroadcaster().getState()
    return null
  })

  handle('broadcast-command', (event, command: unknown) => {
    if (event.sender.id !== getMainWindow()?.webContents.id || !isBroadcastCommand(command))
      return null
    return getBroadcaster().command(command)
  })

  handle('choose-broadcast-folder', async (event, kind: unknown) => {
    const window = getMainWindow()
    if (!window || event.sender.id !== window.webContents.id) return null
    if (kind !== 'obsConfig' && kind !== 'obsInstall') return null
    const paths = getBroadcaster().getState().paths
    const result = await dialog.showOpenDialog(window, {
      properties: ['openDirectory'],
      defaultPath: paths[kind]
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  handle('set-update-channel', (event, channel: unknown) => {
    if (event.sender.id !== getMainWindow()?.webContents.id) return
    if (channel === 'stable' || channel === 'beta') return setUpdateChannel(channel)
    return null
  })

  handle('install-update', async (event) => {
    if (event.sender.id !== getMainWindow()?.webContents.id) return
    const state = getUpdateState()
    if (state?.phase !== 'ready' || state.checking) return
    await shutdownBroadcast()
    // Nothing is ever installed without this click. NSIS then replaces the
    // files under a running process and relaunches it, so the layout must
    // already be on disk rather than waiting for `before-quit`.
    flushSettings()
    installUpdate()
  })

  handle('open-release-page', () => openReleasePage())
  handle('kwin-pin-register', () => registerKwinPin())

}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const window = getMainWindow()
    if (!window) return

    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  })

  registerIpcHandlers()

  app.whenReady().then(() => {
    electronApp.setAppUserModelId(APP_USER_MODEL_ID)

    // Must run before any window opens so the very first WHEP request is
    // already free of the Fetch Metadata headers.
    relaxFetchMetadata()

    void initKwinPin()
    startKwinPinWatcher(onKwinKeepChanged)
    startKwinPinProbe()

    app.on('browser-window-created', (_event, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    createMainWindow()
    // Started after the window exists: the very first check is already in
    // flight by the time the renderer asks for the state.
    initAutoUpdater((state) => sendToMain('update-state', state))

    app.on('activate', () => {
      if (!getMainWindow()) createMainWindow()
    })
  })

  app.on('before-quit', (event) => {
    stopAutoUpdater()
    flushSettings()
    if (broadcaster) {
      event.preventDefault()
      if (!broadcastQuitPending) {
        broadcastQuitPending = true
        void shutdownBroadcast().finally(() => app.quit())
      }
    }
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      closeAllStreamWindows()
      app.quit()
    }
  })
}
