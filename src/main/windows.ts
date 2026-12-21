import { app, BrowserWindow, screen, shell } from 'electron'
import { join } from 'path'
import { watchKwinMinimized } from './linux-window-focus'
import { is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import type {
  GridWindowKind,
  GridWindowStream,
  StreamWindowPayload,
  StreamWindowUpdate
} from '../shared/types'
import { clearStreamLayout, isPinned, readSettings, setPinned, updateSettings } from './settings'

type FloatingWindowEntry = {
  window: BrowserWindow
  returning: boolean
  hovered: boolean
  pinned: boolean
  fullscreen: boolean
  /** Last click-through state sent to the renderer, to avoid redundant IPC. */
  clickThrough: boolean
}

type StreamWindowEntry = FloatingWindowEntry & {
  ratio: number | null
  lastBounds: Electron.Rectangle
}

type GridWindowEntry = FloatingWindowEntry & { streams: GridWindowStream[] }

const streamWindows = new Map<string, StreamWindowEntry>()
const gridWindows = new Map<GridWindowKind, GridWindowEntry>()

function floatingWindows(): FloatingWindowEntry[] {
  return [...streamWindows.values(), ...gridWindows.values()]
}

let mainWindow: BrowserWindow | null = null
let mainMinimized = false

/** Main window chassis minimum: wide enough for a default tile and the padding. */
const MAIN_MIN_WIDTH = 720
const MAIN_MIN_HEIGHT = 520

/** The cursor is polled so the popup controls also react over the drag region. */
const HOVER_POLL_MS = 80

/**
 * Focus moves between our own windows (main <-> popup) emit a blur immediately
 * followed by a focus. Applying the mode without a short delay would flash the
 * click-through state and steal a frame from the renderer.
 */
const FOCUS_DEBOUNCE_MS = 40

/**
 * Fullscreen miniatures hide their controls the way the live tiles do: the
 * controls only surface in a band at the top or bottom of the screen, and
 * fade again once the cursor has been still for a while.
 */
const FULLSCREEN_IDLE_HIDE_MS = 2500
const FULLSCREEN_BAND_MIN = 90
const FULLSCREEN_BAND_RATIO = 0.18

let hoverTimer: ReturnType<typeof setInterval> | null = null
let focusTimer: NodeJS.Timeout | null = null

/** Cursor bookkeeping for the fullscreen hover bands (pollStreamWindowHover). */
let lastCursor: { x: number; y: number } | null = null
let lastCursorMovedAt = 0

/**
 * True when the IPC sender is one of the app's own windows (main or a
 * miniature). Every ipcMain handler runs through this check so a compromised
 * renderer cannot drive windows or settings it does not own.
 */
export function isKnownSender(webContentsId: number): boolean {
  const mainWindow = getMainWindow()
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id === webContentsId) {
    return true
  }

  for (const entry of floatingWindows()) {
    if (!entry.window.isDestroyed() && entry.window.webContents.id === webContentsId) return true
  }

  return false
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

export function sendToMain(channel: string, ...args: unknown[]): void {
  const window = getMainWindow()
  if (window) window.webContents.send(channel, ...args)
}

function multiviewHasFocus(): boolean {
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && !focused.isDestroyed() && focused !== mainWindow) return true

  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainMinimized &&
    !mainWindow.isMinimized() &&
    (focused === mainWindow || mainWindow.isFocused())
  )
    return true

  for (const entry of floatingWindows()) {
    if (!entry.window.isDestroyed() && entry.window.isFocused()) return true
  }

  return false
}

/**
 * Click-through is automatic and focus driven: while another application (a
 * game, typically) owns the focus, pinned floating windows let mouse and
 * keyboard through so the game keeps control. Bringing MultiView back to the
 * front restores them. Unpinned windows are normal desktop windows and are
 * never affected.
 *
 * A minimized main window owns no focus even if Electron still reports it as
 * focused: the miniatures must stay click-through while MultiView is out of
 * the front, so the KWin watcher state participates here.
 *
 * Electron has no global switch, so the state is applied to every window.
 */
function applyPointerMode(): void {
  const interactive = multiviewHasFocus()

  for (const entry of floatingWindows()) {
    const { window } = entry
    if (window.isDestroyed()) continue

    const clickThrough = !interactive && entry.pinned

    window.setFocusable(!clickThrough)

    if (clickThrough) {
      window.setIgnoreMouseEvents(true, { forward: true })
    } else {
      window.setIgnoreMouseEvents(false)
    }

    if (clickThrough !== entry.clickThrough) {
      entry.clickThrough = clickThrough
      window.webContents.send('stream-window-pointer-mode', clickThrough)
    }
  }
}

function schedulePointerMode(): void {
  if (focusTimer) clearTimeout(focusTimer)
  focusTimer = setTimeout(() => {
    focusTimer = null
    applyPointerMode()
  }, FOCUS_DEBOUNCE_MS)
}

app.on('browser-window-focus', schedulePointerMode)
app.on('browser-window-blur', schedulePointerMode)

function openExternalSafe(rawUrl: string): void {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      void shell.openExternal(parsed.toString())
    }
  } catch {
    // Ignore malformed URLs instead of handing them to the OS.
  }
}

function hardenWindow(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler((details) => {
    openExternalSafe(details.url)
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    const current = window.webContents.getURL()
    if (url === current) return

    const devOrigin = process.env['ELECTRON_RENDERER_URL']
    if (devOrigin && url.startsWith(devOrigin)) return
    if (!devOrigin && url.startsWith('file://')) return

    event.preventDefault()
    openExternalSafe(url)
  })
}

/** True when at least a corner of the window would land on a live display. */
function onScreen(bounds: { x: number; y: number; width: number; height: number }): boolean {
  return screen
    .getAllDisplays()
    .some(
      (display) =>
        bounds.x < display.workArea.x + display.workArea.width &&
        bounds.x + bounds.width > display.workArea.x &&
        bounds.y < display.workArea.y + display.workArea.height &&
        bounds.y + bounds.height > display.workArea.y
    )
}

function safeBounds(
  bounds: { x?: number; y?: number; width: number; height: number } | undefined,
  fallback: { x?: number; y?: number; width: number; height: number }
): Electron.Rectangle {
  if (!bounds || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) {
    return { ...fallback, x: fallback.x ?? 80, y: fallback.y ?? 80 }
  }

  const x = Number.isFinite(bounds.x) ? (bounds.x as number) : 80
  const y = Number.isFinite(bounds.y) ? (bounds.y as number) : 80

  return onScreen({ x, y, width: bounds.width, height: bounds.height })
    ? { x, y, width: Math.round(bounds.width), height: Math.round(bounds.height) }
    : { ...fallback, x: fallback.x ?? 80, y: fallback.y ?? 80 }
}

function loadRenderer(window: BrowserWindow, query?: Record<string, string>): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']

  if (is.dev && devUrl) {
    const url = new URL(devUrl)
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value)
    void window.loadURL(url.toString())
    return
  }

  void window.loadFile(join(__dirname, '../renderer/index.html'), query ? { query } : undefined)
}

export function createMainWindow(): BrowserWindow {
  const bounds = safeBounds(readSettings().main, { width: 1100, height: 780 })

  const window = new BrowserWindow({
    ...bounds,
    minWidth: MAIN_MIN_WIDTH,
    minHeight: MAIN_MIN_HEIGHT,
    show: false,
    // Matches the app background so the first paint is not a grey/white flash
    // before the renderer CSS lands on cold starts.
    backgroundColor: '#050609',
    autoHideMenuBar: true,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // The preload only needs contextBridge + ipcRenderer: keep the
      // renderer sandboxed to shrink the attack surface.
      sandbox: true
    }
  })

  mainWindow = window
  mainMinimized = false
  const stopMinimizedWatcher = watchKwinMinimized((minimized) => {
    mainMinimized = minimized
    schedulePointerMode()
  })
  window.on('minimize', () => {
    mainMinimized = true
    schedulePointerMode()
  })
  window.on('restore', () => {
    mainMinimized = false
    schedulePointerMode()
  })
  hardenWindow(window)

  window.on('ready-to-show', () => window.show())

  const persistMain = (): void => {
    if (window.isMinimized() || window.isMaximized() || window.isFullScreen()) return
    updateSettings((settings) => {
      settings.main = window.getBounds()
    })
  }

  window.on('move', persistMain)
  window.on('resize', persistMain)
  window.on('close', persistMain)

  window.on('closed', () => {
    stopMinimizedWatcher()
    if (mainWindow === window) mainWindow = null

    if (process.platform !== 'darwin') {
      closeAllStreamWindows()
    }
  })

  // --view= allows launching straight on a tab (used for screenshots).
  const viewArg = process.argv.find((arg) => arg.startsWith('--view='))
  loadRenderer(window, viewArg ? { view: viewArg.slice('--view='.length) } : undefined)
  return window
}

/**
 * Keeps the main window at least as wide as the widest video tile: a manually
 * frozen tile is then never squeezed again when the window is resized. Capped to
 * the current display so an oversized tile cannot lock the window off-screen.
 */
export function setMainMinimumWidth(width: number): void {
  const window = getMainWindow()
  if (!window || !Number.isFinite(width)) return

  const [, minHeight] = window.getMinimumSize()
  const { workAreaSize } = screen.getDisplayMatching(window.getBounds())
  const nextWidth = Math.round(Math.min(Math.max(width, MAIN_MIN_WIDTH), workAreaSize.width))

  if (nextWidth === window.getMinimumSize()[0]) return

  window.setMinimumSize(nextWidth, minHeight)
}

/**
 * Saves the restored-state layout, never a transient one: minimized,
 * maximized and fullscreen geometry must not come back as the "normal" size
 * of the next miniature, and closing from the taskbar fires a last move with
 * the window parked far off screen — the previous on-screen position is the
 * one worth keeping.
 */
function persistStreamBounds(entry: StreamWindowEntry, id: string): void {
  const { window } = entry
  if (window.isDestroyed()) return
  if (window.isMinimized() || window.isMaximized() || window.isFullScreen()) return

  const bounds = window.getBounds()
  if (!onScreen(bounds)) return

  updateSettings((settings) => {
    settings.streams ??= {}
    settings.streams[id] = bounds
  })
}

/**
 * A single resize listener per window keeps the saved position, the saved size
 * and the requested video ratio in sync (previously `removeAllListeners` killed
 * the persistence listener as soon as the video ratio was known).
 */
function enforceRatio(entry: StreamWindowEntry, id: string): void {
  const { window } = entry
  if (window.isDestroyed()) return

  // In fullscreen the geometry belongs to the display: resizing it back to
  // the video ratio would fight the transition, and its bounds are never a
  // layout worth saving.
  if (window.isFullScreen()) return

  const current = window.getBounds()

  if (!entry.ratio) {
    entry.lastBounds = current
    persistStreamBounds(entry, id)
    return
  }

  const currentRatio = current.width / Math.max(1, current.height)

  if (Math.abs(currentRatio - entry.ratio) <= 0.012) {
    entry.lastBounds = current
    persistStreamBounds(entry, id)
    return
  }

  const widthChange = Math.abs(current.width - entry.lastBounds.width)
  const heightChange = Math.abs(current.height - entry.lastBounds.height)

  const width =
    widthChange >= heightChange
      ? current.width
      : Math.max(320, Math.round(current.height * entry.ratio))
  const height =
    widthChange >= heightChange
      ? Math.max(180, Math.round(current.width / entry.ratio))
      : current.height

  const next = { x: current.x, y: current.y, width, height }
  window.setBounds(next)
  entry.lastBounds = next
  persistStreamBounds(entry, id)
}

function initializeFloatingWindow(entry: FloatingWindowEntry): void {
  const { window } = entry
  hardenWindow(window)
  startHoverPolling()

  window.setAlwaysOnTop(entry.pinned, 'screen-saver')
  window.setSkipTaskbar(entry.pinned)
  applyPointerMode()

  window.on('show', () => {
    if (!window.isDestroyed() && entry.pinned) window.setAlwaysOnTop(true, 'screen-saver')
  })
  window.on('page-title-updated', (event) => event.preventDefault())

  const reportFullscreen = (): void => {
    if (window.isDestroyed()) return
    const fullscreen = window.isFullScreen()
    if (fullscreen === entry.fullscreen) return
    entry.fullscreen = fullscreen
    entry.hovered = false
    window.webContents.send('stream-window-hover', false)
    window.webContents.send('stream-window-fullscreen', fullscreen)
  }
  window.on('enter-full-screen', reportFullscreen)
  window.on('leave-full-screen', reportFullscreen)

  window.webContents.on('did-finish-load', () => {
    entry.hovered = false
    applyPointerMode()
    window.webContents.send('stream-window-pointer-mode', entry.clickThrough)
  })
}

function stopFloatingPollingIfEmpty(): void {
  if (streamWindows.size !== 0 || gridWindows.size !== 0) return
  stopHoverPolling()
  if (focusTimer) {
    clearTimeout(focusTimer)
    focusTimer = null
  }
}

export function openStreamWindow(payload: StreamWindowPayload): void {
  if (
    !payload ||
    typeof payload.id !== 'string' ||
    typeof payload.name !== 'string' ||
    typeof payload.url !== 'string'
  ) {
    throw new Error('invalid-stream')
  }

  let protocol: string
  try {
    protocol = new URL(payload.url).protocol
  } catch {
    throw new Error('invalid-stream-url')
  }

  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error('invalid-stream-url')
  }

  const existing = streamWindows.get(payload.id)
  if (existing && !existing.window.isDestroyed()) {
    existing.window.show()
    existing.window.focus()
    return
  }

  const bounds = safeBounds(readSettings().streams?.[payload.id], {
    width: 800,
    height: 520
  })

  const pinned = typeof payload.pinned === 'boolean' ? payload.pinned : isPinned(payload.id)
  const volume = Number.isFinite(payload.volume) ? Math.min(100, Math.max(0, payload.volume)) : 70
  const muted = typeof payload.muted === 'boolean' ? payload.muted : true

  const window = new BrowserWindow({
    ...bounds,
    minWidth: 360,
    minHeight: 260,
    frame: false,
    title: payload.name,
    backgroundColor: '#050609',
    icon,
    useContentSize: true,
    autoHideMenuBar: true,
    skipTaskbar: pinned,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true
    }
  })

  const entry: StreamWindowEntry = {
    window,
    ratio: null,
    lastBounds: bounds,
    returning: false,
    hovered: false,
    pinned,
    fullscreen: false,
    clickThrough: false
  }

  streamWindows.set(payload.id, entry)
  initializeFloatingWindow(entry)

  window.on('move', () => persistStreamBounds(entry, payload.id))
  window.on('resize', () => enforceRatio(entry, payload.id))
  window.on('closed', () => {
    if (streamWindows.get(payload.id) === entry) {
      streamWindows.delete(payload.id)
    }

    stopFloatingPollingIfEmpty()

    if (!entry.returning && getMainWindow()) {
      sendToMain('stream-window-closed', payload.id)
    }
  })

  loadRenderer(window, {
    streamPopup: '1',
    streamId: payload.id,
    streamName: payload.name,
    streamUrl: payload.url,
    streamVolume: String(volume),
    streamMuted: muted ? '1' : '0',
    streamPinned: pinned ? '1' : '0'
  })
}

export function getGridWindowKind(senderId: number): GridWindowKind | undefined {
  for (const [kind, entry] of gridWindows) {
    if (!entry.window.isDestroyed() && entry.window.webContents.id === senderId) return kind
  }
  return undefined
}

export function getGridWindowStreams(kind: GridWindowKind): GridWindowStream[] {
  return gridWindows.get(kind)?.streams ?? []
}

export function updateGridWindow(kind: GridWindowKind, streams: GridWindowStream[]): void {
  const entry = gridWindows.get(kind)
  if (!entry || entry.window.isDestroyed()) return
  entry.streams = streams
  entry.window.webContents.send('grid-window-streams', streams)
}

export function openGridWindow(kind: GridWindowKind, streams: GridWindowStream[]): void {
  const existing = gridWindows.get(kind)
  if (existing && !existing.window.isDestroyed()) {
    updateGridWindow(kind, streams)
    existing.window.show()
    existing.window.focus()
    return
  }

  const settings = readSettings()
  const pinnedKey = kind === 'live' ? 'livePinned' : 'spectatorPinned'
  const bounds = safeBounds(settings[kind], { width: 900, height: 560 })
  const pinned = settings[pinnedKey] ?? true
  const window = new BrowserWindow({
    ...bounds,
    minWidth: 360,
    minHeight: 230,
    show: false,
    frame: false,
    title: kind === 'live' ? 'MultiView — Live' : 'MultiView — Spectator',
    backgroundColor: '#050609',
    icon,
    useContentSize: true,
    autoHideMenuBar: true,
    skipTaskbar: pinned,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true
    }
  })
  const entry: GridWindowEntry = {
    window,
    streams,
    returning: false,
    hovered: false,
    pinned,
    fullscreen: false,
    clickThrough: false
  }
  gridWindows.set(kind, entry)
  initializeFloatingWindow(entry)

  const persistBounds = (): void => {
    if (window.isMinimized() || window.isMaximized() || window.isFullScreen()) return
    const bounds = window.getBounds()
    if (onScreen(bounds))
      updateSettings((settings) => {
        settings[kind] = bounds
      })
  }
  window.on('move', persistBounds)
  window.on('resize', persistBounds)
  window.on('ready-to-show', () => window.show())
  window.on('closed', () => {
    if (gridWindows.get(kind) !== entry) return
    gridWindows.delete(kind)
    stopFloatingPollingIfEmpty()
    sendToMain('grid-window-closed', { kind, returned: entry.returning })
    if (entry.returning) {
      const main = getMainWindow()
      if (main) {
        if (main.isMinimized()) main.restore()
        main.show()
        main.focus()
      }
    }
  })
  window.webContents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3 && !window.isDestroyed()) window.close()
  })

  loadRenderer(window, { gridPopup: kind, gridPinned: pinned ? '1' : '0' })
}

export function closeGridWindow(kind: GridWindowKind, returnToApp: boolean): void {
  const entry = gridWindows.get(kind)
  if (!entry || entry.window.isDestroyed()) return
  entry.returning = returnToApp
  entry.window.close()
}

export function setGridWindowPinned(kind: GridWindowKind, pinned: boolean): void {
  const entry = gridWindows.get(kind)
  if (!entry || entry.window.isDestroyed()) return
  updateSettings((settings) => {
    settings[kind === 'live' ? 'livePinned' : 'spectatorPinned'] = pinned
  })
  entry.pinned = pinned
  entry.window.setAlwaysOnTop(pinned, 'screen-saver')
  entry.window.setSkipTaskbar(pinned)
  applyPointerMode()
}

export function toggleGridWindowFullscreen(kind: GridWindowKind): void {
  const window = gridWindows.get(kind)?.window
  if (window && !window.isDestroyed()) window.setFullScreen(!window.isFullScreen())
}

export function closeStreamWindow(id: string): void {
  const entry = streamWindows.get(id)
  if (!entry || entry.window.isDestroyed()) return

  entry.window.close()
}

/**
 * Pushes a library edit to the open miniature so it follows the stream: the
 * popup was opened with a snapshot of the stream, and would otherwise keep
 * playing the old URL under the new name.
 */
export function updateStreamWindow(update: StreamWindowUpdate): void {
  const entry = streamWindows.get(update.id)
  if (!entry || entry.window.isDestroyed()) return

  entry.window.webContents.send('stream-window-updated', update)
}

export function returnStreamToApp(id: string): void {
  const entry = streamWindows.get(id)

  if (entry && !entry.window.isDestroyed()) {
    entry.returning = true
    entry.window.close()
  }

  sendToMain('stream-window-returned', id)

  const live = gridWindows.get('live')
  const window =
    live?.streams.some((stream) => stream.id === id) && !live.window.isDestroyed()
      ? live.window
      : getMainWindow()
  if (window) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
}

export function setStreamAspectRatio(id: string, ratio: number): void {
  if (!Number.isFinite(ratio) || ratio < 0.2 || ratio > 5) return

  const entry = streamWindows.get(id)
  if (!entry || entry.window.isDestroyed()) return

  entry.ratio = ratio
  const bounds = entry.window.getBounds()
  entry.lastBounds = bounds

  // Keep the ratio while fullscreen, apply the geometry once the window is
  // back to its chassis (the leave-full-screen resize runs enforceRatio).
  if (entry.window.isFullScreen()) return

  const height = Math.max(180, Math.round(bounds.width / ratio))
  if (Math.abs(bounds.height - height) > 2) {
    entry.window.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height })
  } else {
    persistStreamBounds(entry, id)
  }
}

export function setStreamPinned(id: string, pinned: boolean): void {
  setPinned(id, pinned)

  const entry = streamWindows.get(id)
  if (!entry || entry.window.isDestroyed()) return

  entry.pinned = pinned
  entry.window.setAlwaysOnTop(pinned, 'screen-saver')
  entry.window.setSkipTaskbar(pinned)
  applyPointerMode()
}

export function toggleStreamFullscreen(id: string): void {
  const entry = streamWindows.get(id)
  if (!entry || entry.window.isDestroyed()) return

  entry.window.setFullScreen(!entry.window.isFullScreen())
}

export function closeAllStreamWindows(): void {
  stopHoverPolling()

  if (focusTimer) {
    clearTimeout(focusTimer)
    focusTimer = null
  }

  for (const entry of streamWindows.values()) {
    entry.returning = true
    if (!entry.window.isDestroyed()) entry.window.destroy()
  }

  streamWindows.clear()

  const grids = [...gridWindows.values()]
  gridWindows.clear()
  for (const entry of grids) {
    if (!entry.window.isDestroyed()) entry.window.destroy()
  }
}

export function forgetStreamLayout(id: string): void {
  clearStreamLayout(id)
}

/**
 * Frameless stream windows use a native `-webkit-app-region: drag` area, which
 * does not deliver mouse events to the page. The hover state of the popup
 * controls is therefore computed from the real cursor position.
 *
 * A fullscreen window swallows the whole screen: an inside test would keep
 * the controls lit forever. There, like on the live tiles, the controls only
 * surface in the top and bottom bands and fade while the cursor is still.
 */
function pollStreamWindowHover(): void {
  const cursor = screen.getCursorScreenPoint()
  if (!lastCursor || cursor.x !== lastCursor.x || cursor.y !== lastCursor.y) {
    lastCursor = cursor
    lastCursorMovedAt = Date.now()
  }

  for (const entry of floatingWindows()) {
    const { window } = entry
    if (window.isDestroyed()) continue

    let hovered = false

    if (window.isVisible() && !window.isMinimized()) {
      const bounds = window.getBounds()
      const inside =
        cursor.x >= bounds.x &&
        cursor.x < bounds.x + bounds.width &&
        cursor.y >= bounds.y &&
        cursor.y < bounds.y + bounds.height

      if (inside) {
        if (entry.fullscreen) {
          const band = Math.max(
            FULLSCREEN_BAND_MIN,
            Math.round(bounds.height * FULLSCREEN_BAND_RATIO)
          )
          const nearEdge =
            cursor.y <= bounds.y + band || cursor.y >= bounds.y + bounds.height - band
          hovered = nearEdge && Date.now() - lastCursorMovedAt < FULLSCREEN_IDLE_HIDE_MS
        } else {
          hovered = true
        }
      }
    }

    if (hovered === entry.hovered) continue

    entry.hovered = hovered
    window.webContents.send('stream-window-hover', hovered)
  }
}

function startHoverPolling(): void {
  if (hoverTimer) return
  hoverTimer = setInterval(pollStreamWindowHover, HOVER_POLL_MS)
}

function stopHoverPolling(): void {
  if (hoverTimer) clearInterval(hoverTimer)
  hoverTimer = null
  lastCursor = null
  lastCursorMovedAt = 0
}
