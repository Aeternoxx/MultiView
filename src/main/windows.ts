import { app, BrowserWindow, screen, shell } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'path'
import { createInterface } from 'node:readline'
import { is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import type { StreamWindowPayload, StreamWindowUpdate } from '../shared/types'
import { clearStreamLayout, isPinned, readSettings, setPinned, updateSettings } from './settings'

type StreamWindowEntry = {
  window: BrowserWindow
  ratio: number | null
  lastBounds: Electron.Rectangle
  returning: boolean
  hovered: boolean
  pinned: boolean
  fullscreen: boolean
  /** Last click-through state sent to the renderer, to avoid redundant IPC. */
  clickThrough: boolean
}

const streamWindows = new Map<string, StreamWindowEntry>()

let mainWindow: BrowserWindow | null = null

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

  for (const entry of streamWindows.values()) {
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
  if (focused && !focused.isDestroyed()) return true

  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return true

  for (const entry of streamWindows.values()) {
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
  const interactive = multiviewHasFocus() && !mainMinimized

  for (const entry of streamWindows.values()) {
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

/**
 * KWin knows the real minimized state of a Wayland window; Electron keeps
 * reporting the main window as focused while it is minimized, which would
 * leave the miniatures interactive with MultiView out of the front. A tiny
 * KWin scripting poll logs the state to the journal and a journalctl follower
 * turns each line into a pointer-mode refresh.
 */
const MIN_WATCH_SCRIPT =
  "(function(){var m=false;var l=workspace.windowList();for(var i=0;i<l.length;i++){if(l[i].caption=='MultiView')m=l[i].minimized;}console.warn('[MVmin] '+m);})();"

let mainMinimized = false
let minimizedWatcher: { timer: NodeJS.Timeout; reader: ReturnType<typeof spawn> } | null = null

function startMinimizedWatcher(): void {
  if (minimizedWatcher || process.platform !== 'linux') return

  const script = join(tmpdir(), `multiview-min-${process.pid}.js`)
  try {
    writeFileSync(script, MIN_WATCH_SCRIPT)
  } catch {
    return
  }

  const tool = existsSync('/usr/bin/qdbus6') ? 'qdbus6' : 'qdbus'
  const timer = setInterval(() => {
    const load = spawn(
      tool,
      ['org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting.loadScript', script],
      { stdio: 'ignore' }
    )
    load.on('error', () => undefined)
    load.on('close', () => {
      const start = spawn(tool, ['org.kde.KWin', '/Scripting', 'org.kde.kwin.Scripting.start'], {
        stdio: 'ignore'
      })
      start.on('error', () => undefined)
    })
  }, 500)

  const reader = spawn(
    'journalctl',
    ['--user', '-f', '-n', '0', '-o', 'cat', '-g', '\\[MVmin\\]'],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  )
  reader.on('error', () => undefined)
  if (!reader.stdout) {
    clearInterval(timer)
    return
  }

  const lines = createInterface({ input: reader.stdout })
  lines.on('line', (line) => {
    const minimized = line.endsWith('true')
    if (mainMinimized === minimized) return
    mainMinimized = minimized
    schedulePointerMode()
  })

  minimizedWatcher = { timer, reader }
  app.once('before-quit', () => {
    clearInterval(minimizedWatcher?.timer)
    lines.close()
    minimizedWatcher?.reader.kill()
  })
}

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
  hardenWindow(window)
  startHoverPolling()

  window.setAlwaysOnTop(pinned, 'screen-saver')
  window.setSkipTaskbar(pinned)
  applyPointerMode()

  // Keep detached video windows above other applications, including games.
  window.on('show', () => {
    if (!window.isDestroyed() && entry.pinned) {
      window.setAlwaysOnTop(true, 'screen-saver')
    }
  })

  window.on('move', () => persistStreamBounds(entry, payload.id))
  window.on('resize', () => enforceRatio(entry, payload.id))
  window.on('page-title-updated', (event) => event.preventDefault())

  // Fullscreen is the one mode the frameless page cannot observe itself: the
  // renderer is told so the button can show the matching icon, and the hover
  // state is reset because the poll recomputes it from the fullscreen bands.
  const reportFullscreen = (): void => {
    const fullscreen = window.isFullScreen()
    if (window.isDestroyed() || fullscreen === entry.fullscreen) return

    entry.fullscreen = fullscreen
    entry.hovered = false
    window.webContents.send('stream-window-hover', false)
    window.webContents.send('stream-window-fullscreen', fullscreen)
  }

  window.on('enter-full-screen', reportFullscreen)
  window.on('leave-full-screen', reportFullscreen)

  // The renderer starts with no hover state: force the next poll to send it.
  window.webContents.on('did-finish-load', () => {
    entry.hovered = false
    entry.clickThrough = false
    applyPointerMode()
  })

  window.on('closed', () => {
    if (streamWindows.get(payload.id) === entry) {
      streamWindows.delete(payload.id)
    }

    if (streamWindows.size === 0) {
      stopHoverPolling()

      if (focusTimer) {
        clearTimeout(focusTimer)
        focusTimer = null
      }
    }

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

  const window = getMainWindow()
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

  for (const entry of streamWindows.values()) {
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
  startMinimizedWatcher()
  hoverTimer = setInterval(pollStreamWindowHover, HOVER_POLL_MS)
}

function stopHoverPolling(): void {
  if (hoverTimer) clearInterval(hoverTimer)
  hoverTimer = null
  lastCursor = null
  lastCursorMovedAt = 0
}
