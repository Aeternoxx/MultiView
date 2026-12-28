import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import type {
  AppState,
  AudioState,
  GridWindowAction,
  GridWindowStream,
  GridWindowTileSize,
  Stream
} from '@shared/types'
import { useI18n, type TranslationKey } from '../i18n'
import { usePersistentState } from '../hooks/usePersistentState'
import { useBroadcast } from '../hooks/useBroadcast'
import { useUpdate } from '../hooks/useUpdate'
import { newStreamId } from '../lib/id'
import { getAvailability, setAvailability, subscribeAvailability } from '../lib/availability'
import { clearProbeCache, invalidateProbeCache } from '../lib/probe'
import { DEFAULT_ICE_CONFIG, parseIceConfig, toIceServers, type IceConfig } from '../lib/ice'
import {
  DEFAULT_AUDIO,
  parseAudioMap,
  parseStreams,
  parseTileSizes,
  STORAGE_KEYS,
  type AudioMap,
  type TileSize
} from '../lib/storage'
import { isDuplicateStreamUrl, normalizeStreamUrl } from '../lib/url'
import { DEFAULT_TILE_WIDTH, fitLiveTiles } from '../lib/tiles'
import { BroadcastPage } from './BroadcastPage'
import { ConfirmDialog } from './ConfirmDialog'
import { EmptyState } from './EmptyState'
import { Footer } from './Footer'
import { Icon } from './Icon'
import { LibraryRow } from './LibraryRow'
import { SettingsDialog } from './SettingsDialog'
import { LiveGrid } from './LiveGrid'
import { LiveStreamPicker } from './LiveStreamPicker'
import { StreamFormDialog } from './StreamFormDialog'
import { TopBar, type MainView as View } from './TopBar'

type StreamDialogState = { mode: 'add' } | { mode: 'edit'; stream: Stream }

const DEFAULT_ASPECT_RATIO = 16 / 9

function nextDefaultName(streams: Stream[]): string {
  const used = new Set<number>()

  for (const stream of streams) {
    const match = /^Flux\s+(\d+)$/i.exec(stream.name)
    if (match) used.add(Number(match[1]))
  }

  let number = 1
  while (used.has(number)) number += 1

  return `Flux ${number}`
}

export function MainApp(): React.JSX.Element {
  const { t } = useI18n()

  const [streams, setStreams] = usePersistentState<Stream[]>(STORAGE_KEYS.streams, parseStreams, [])
  const [tileSizes, setTileSizes] = usePersistentState<Record<string, TileSize>>(
    STORAGE_KEYS.tileSizes,
    parseTileSizes,
    {}
  )
  const [audioMap, setAudioMap] = usePersistentState<AudioMap>(
    STORAGE_KEYS.audio,
    parseAudioMap,
    {}
  )
  const [ice, setIce] = usePersistentState<IceConfig>(
    STORAGE_KEYS.ice,
    parseIceConfig,
    DEFAULT_ICE_CONFIG
  )

  const [runningIds, setRunningIds] = useState<string[]>([])
  const [detachedIds, setDetachedIds] = useState<string[]>([])
  const [aspectRatios, setAspectRatios] = useState<Record<string, number>>({})
  const [view, setView] = useState<View>(() => {
    const requested = new URLSearchParams(window.location.search).get('view')
    return requested === 'live' || requested === 'broadcast' ? requested : 'library'
  })
  const [theater, setTheater] = useState(false)
  const [theaterHot, setTheaterHot] = useState(false)
  const theaterHotTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const preTheaterSizes = useRef<Record<string, GridWindowTileSize> | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [liveFloating, setLiveFloating] = useState(false)
  const [streamDialog, setStreamDialog] = useState<StreamDialogState | null>(null)
  const [pendingRemoval, setPendingRemoval] = useState<Stream | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [appState, setAppState] = useState<AppState>({ version: '' })
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [availabilityTick, setAvailabilityTick] = useState(0)
  const libraryListRef = useRef<HTMLDivElement>(null)
  const liveGridRef = useRef<HTMLDivElement>(null)
  const pendingFitRef = useRef(false)
  const update = useUpdate()
  const broadcast = useBroadcast()
  const [updateNotice, setUpdateNotice] = useState('')

  const iceServers = useMemo(() => toIceServers(ice), [ice])

  // Streams on screen in the Live view: playing tiles and floating windows.
  const liveIds = useMemo(
    () =>
      streams
        .filter((stream) => runningIds.includes(stream.id) || detachedIds.includes(stream.id))
        .map((stream) => stream.id),
    [streams, runningIds, detachedIds]
  )

  const selectedAvailableCount = useSyncExternalStore(
    subscribeAvailability,
    () =>
      streams.filter(
        (stream) =>
          selectedIds.includes(stream.id) &&
          !liveIds.includes(stream.id) &&
          getAvailability(stream.url) === 'online'
      ).length,
    () => 0
  )

  const getAudio = useCallback(
    (id: string): AudioState => audioMap[id] ?? DEFAULT_AUDIO,
    [audioMap]
  )

  const liveStreams = useMemo<GridWindowStream[]>(
    () =>
      streams
        .filter((stream) => liveIds.includes(stream.id))
        .map((stream) => ({
          ...stream,
          audio: getAudio(stream.id),
          aspectRatio: aspectRatios[stream.id] ?? DEFAULT_ASPECT_RATIO,
          detached: detachedIds.includes(stream.id),
          size: tileSizes[stream.id]
        })),
    [streams, liveIds, detachedIds, getAudio, aspectRatios, tileSizes]
  )

  useEffect(() => {
    if (liveFloating) void window.api.updateGridWindow(liveStreams).catch(console.error)
  }, [liveFloating, liveStreams])

  const openFloatingGrid = async (): Promise<void> => {
    if (liveFloating || liveStreams.length === 0) return
    setLiveFloating(true)
    try {
      await window.api.openGridWindow(liveStreams)
    } catch (error) {
      setLiveFloating(false)
      console.error('[MultiView] Unable to open the floating grid:', error)
      setNotice(t('stream.detachFailed'))
    }
  }

  const updateAudio = useCallback(
    (id: string, audio: AudioState): void => {
      setAudioMap((current) => ({ ...current, [id]: audio }))
    },
    [setAudioMap]
  )

  const unmutedIds = useMemo(
    () => streams.filter((stream) => !getAudio(stream.id).muted).map((stream) => stream.id),
    [streams, getAudio]
  )

  const soloStream = useCallback(
    (id: string): void => {
      setAudioMap((current) => {
        const next: AudioMap = {}

        for (const stream of streams) {
          const audio = current[stream.id] ?? DEFAULT_AUDIO
          next[stream.id] =
            stream.id === id
              ? { volume: audio.volume || 40, muted: false }
              : { ...audio, muted: true }
        }

        return next
      })
    },
    [streams, setAudioMap]
  )

  // The main window may never be narrower than the widest video tile, otherwise
  // a manually resized tile would be squeezed again by the grid.
  const widestTile = useMemo(() => {
    let widest = DEFAULT_TILE_WIDTH

    for (const stream of streams) {
      const width = tileSizes[stream.id]?.width ?? 0
      if (width > widest) widest = width
    }

    return widest
  }, [streams, tileSizes])

  useEffect(() => {
    // Measured from the DOM so the workspace padding and the window frame are
    // taken into account without duplicating CSS values here.
    if (view === 'live' && liveFloating) {
      void window.api.setMainMinimumWidth(0)
      return
    }
    if (view === 'broadcast') return
    const grid = view === 'library' ? libraryListRef.current : liveGridRef.current
    const contentWidth = document.documentElement.clientWidth
    const workspaceChrome = grid
      ? Math.max(0, contentWidth - grid.getBoundingClientRect().width)
      : 0
    const frameChrome = Math.max(0, window.outerWidth - window.innerWidth)

    void window.api.setMainMinimumWidth(Math.ceil(widestTile + workspaceChrome + frameChrome))
  }, [widestTile, view, liveFloating])

  useEffect(() => {
    let cancelled = false

    void window.api.getAppState().then((state) => {
      if (!cancelled) setAppState(state)
    })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const offClosed = window.api.onStreamWindowClosed((id) => {
      setDetachedIds((current) => current.filter((item) => item !== id))
      setRunningIds((current) => current.filter((item) => item !== id))
    })

    const offReturned = window.api.onStreamWindowReturned((id) => {
      setDetachedIds((current) => current.filter((item) => item !== id))
      // Returning from the floating window keeps the stream playing in the app.
      setRunningIds((current) => (current.includes(id) ? current : [...current, id]))
    })

    const offAudio = window.api.onStreamAudioUpdated((update) => {
      setAudioMap((current) => ({
        ...current,
        [update.id]: { volume: update.volume, muted: update.muted }
      }))
    })

    return () => {
      offClosed()
      offReturned()
      offAudio()
    }
  }, [setAudioMap])

  const deleteStream = (id: string): void => {
    if (detachedIds.includes(id)) void window.api.closeStreamWindow(id)

    setStreams((current) => current.filter((stream) => stream.id !== id))
    setRunningIds((current) => current.filter((item) => item !== id))
    setDetachedIds((current) => current.filter((item) => item !== id))
    setSelectedIds((current) => current.filter((item) => item !== id))
    setTileSizes((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    setAudioMap((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
    setAspectRatios((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })

    void window.api.forgetStreamLayout(id)
  }

  const requestRemoval = (id: string): void => {
    const target = streams.find((stream) => stream.id === id)
    if (target) setPendingRemoval(target)
  }

  const confirmRemoval = (): void => {
    if (!pendingRemoval) return

    const id = pendingRemoval.id
    setPendingRemoval(null)
    deleteStream(id)
  }

  const saveStream = (id: string | null, name: string, url: string): TranslationKey | null => {
    const normalized = normalizeStreamUrl(url)
    if (!normalized) return 'form.invalidUrl'

    if (isDuplicateStreamUrl(streams, normalized, id ?? undefined)) {
      return 'form.duplicateUrl'
    }

    const trimmed = name.trim()

    if (id === null) {
      const stream: Stream = {
        id: newStreamId(),
        name: trimmed || nextDefaultName(streams),
        url: normalized
      }

      setStreams((current) => [...current, stream])
      return null
    }

    setStreams((current) =>
      current.map((stream) =>
        stream.id === id ? { ...stream, name: trimmed || stream.name, url: normalized } : stream
      )
    )

    // An open miniature keeps the snapshot it was opened with: push the edit
    // so it follows the new name and restarts playback on the new URL.
    if (detachedIds.includes(id)) {
      void window.api.updateStreamWindow({
        id,
        name: trimmed || undefined,
        url: normalized
      })
    }

    setAspectRatios((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })

    return null
  }

  /**
   * Starts a list of streams, then opens the Live view with an automatic fit.
   * Undetected streams are skipped (playback stays blocked, like the row's
   * own button does).
   */
  const startStreams = useCallback(
    (ids: string[]): void => {
      const toStart = ids.filter((id) => {
        if (runningIds.includes(id) || detachedIds.includes(id)) return false

        const stream = streams.find((item) => item.id === id)
        return stream !== undefined && getAvailability(stream.url) === 'online'
      })

      if (toStart.length === 0) return

      setRunningIds((current) => [...current, ...toStart])
      setSelectedIds((current) => current.filter((item) => !toStart.includes(item)))
      pendingFitRef.current = !liveFloating
      setView('live')
    },
    [runningIds, detachedIds, streams, liveFloating]
  )

  const stopStream = useCallback((id: string): void => {
    setRunningIds((current) => current.filter((item) => item !== id))
  }, [])

  const toggleFromLibrary = (id: string): void => {
    if (detachedIds.includes(id)) {
      void window.api.closeStreamWindow(id)
      setRunningIds((current) => current.filter((item) => item !== id))
      return
    }

    if (runningIds.includes(id)) stopStream(id)
    else startStreams([id])
  }

  const stopAllRunning = (): void => {
    if (runningIds.length === 0 && detachedIds.length === 0) return

    for (const id of detachedIds) void window.api.closeStreamWindow(id)
    setRunningIds([])
  }

  const autoFitLiveGrid = useCallback((): void => {
    const grid = liveGridRef.current
    if (!grid || liveFloating) return
    const size = fitLiveTiles(grid, liveStreams)
    if (!size) return
    setTileSizes((current) => ({
      ...current,
      ...Object.fromEntries(liveIds.map((id) => [id, size]))
    }))
  }, [liveIds, liveStreams, liveFloating, setTileSizes])

  const changeLiveSelection = (id: string, checked: boolean): void => {
    if (!checked) {
      if (detachedIds.includes(id)) void window.api.closeStreamWindow(id)
      stopStream(id)
      return
    }
    const stream = streams.find((item) => item.id === id)
    if (!stream || liveIds.includes(id) || getAvailability(stream.url) !== 'online') return
    setRunningIds((current) => (current.includes(id) ? current : [...current, id]))
    setSelectedIds((current) => current.filter((item) => item !== id))
  }

  // A launch from the Library fits the grid once the Live tiles are rendered.
  useEffect(() => {
    if (view !== 'live' || !pendingFitRef.current) return

    pendingFitRef.current = false
    const frame = requestAnimationFrame(() => autoFitLiveGrid())
    return () => cancelAnimationFrame(frame)
  }, [view, liveIds, autoFitLiveGrid])

  const detachStream = async (stream: Stream): Promise<void> => {
    // Transferring an already playing tile is allowed. A new miniature
    // must pass the same availability check as a new Live tile.
    if (detachedIds.includes(stream.id)) return
    if (!runningIds.includes(stream.id) && getAvailability(stream.url) !== 'online') return

    const audio = getAudio(stream.id)

    try {
      await window.api.openStreamWindow({
        id: stream.id,
        name: stream.name,
        url: stream.url,
        volume: audio.volume,
        muted: audio.muted
      })

      invalidateProbeCache(stream.url)
      setAvailability(stream.url, 'checking')
      setDetachedIds((current) => (current.includes(stream.id) ? current : [...current, stream.id]))
    } catch (error) {
      console.error('[MultiView] Unable to open floating window:', error)
      setNotice(t('stream.detachFailed'))
    }
  }

  /**
   * Launches the selected streams directly as floating miniatures. With a
   * single stream it opens one window per stream; with several it opens one
   * floating grid window holding them all.
   */
  const startAsMiniatures = async (ids: string[]): Promise<void> => {
    const toOpen = ids.filter((id) => {
      if (detachedIds.includes(id) || runningIds.includes(id)) return false

      const stream = streams.find((item) => item.id === id)
      return stream !== undefined && getAvailability(stream.url) === 'online'
    })

    if (toOpen.length === 0) return

    setSelectedIds((current) => current.filter((item) => !toOpen.includes(item)))

    for (const id of toOpen) {
      const stream = streams.find((item) => item.id === id)
      if (stream) await detachStream(stream)
    }
  }

  /** Launches the selected streams together in one floating grid window. */
  const startAsGrid = async (ids: string[]): Promise<void> => {
    const toOpen = ids.filter((id) => {
      if (detachedIds.includes(id) || runningIds.includes(id)) return false
      const stream = streams.find((item) => item.id === id)
      return stream !== undefined && getAvailability(stream.url) === 'online'
    })
    if (toOpen.length === 0) return

    setSelectedIds((current) => current.filter((item) => !toOpen.includes(item)))
    const gridStreams = toOpen
      .map((id) => streams.find((item) => item.id === id))
      .filter((stream): stream is Stream => stream !== undefined)
      .map((stream) => ({
        ...stream,
        audio: getAudio(stream.id),
        aspectRatio: aspectRatios[stream.id] ?? DEFAULT_ASPECT_RATIO,
        detached: false
      }))
    try {
      await window.api.gridWindowLaunch(gridStreams)
    } catch (error) {
      console.error('[MultiView] Unable to open the floating grid:', error)
      setNotice(t('stream.detachFailed'))
    }
  }

  /** « Tout cocher »: the selection picks up every checkable stream. */
  const selectAllAvailable = (): void => {
    setSelectedIds((current) => {
      const next = [...current]

      for (const stream of streams) {
        if (runningIds.includes(stream.id) || detachedIds.includes(stream.id)) continue
        if (getAvailability(stream.url) !== 'online') continue
        if (!next.includes(stream.id)) next.push(stream.id)
      }

      return next
    })
  }

  /**
   * Drops the cached probe results and restarts the probe loop of every
   * stopped stream: the states shown become the ground truth at once.
   */
  const refreshAvailability = (): void => {
    clearProbeCache()
    for (const stream of streams) {
      if (!liveIds.includes(stream.id)) setAvailability(stream.url, 'checking')
    }
    setAvailabilityTick((current) => current + 1)
  }

  const reorderStream = (targetId: string, sourceId: string | null = draggedId): void => {
    if (!sourceId || sourceId === targetId) return

    setStreams((current) => {
      const from = current.findIndex((stream) => stream.id === sourceId)
      const to = current.findIndex((stream) => stream.id === targetId)
      if (from < 0 || to < 0) return current

      const next = [...current]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })

    setDraggedId(null)
  }

  const exportStreams = async (): Promise<void> => {
    const success = await window.api.exportStreams(streams)
    setNotice(t(success ? 'settings.notice.exported' : 'settings.notice.exportFailed'))
  }

  const importStreams = async (): Promise<void> => {
    const result = await window.api.importStreams()
    if (!result) return

    if (result.streams.length === 0) {
      setNotice(t('settings.notice.importFailed'))
      return
    }

    // Merge by URL and never reuse an id the library already holds: storage
    // parsing keeps only the first entry of each id, so two entries sharing
    // one would silently collapse into a single stream at the next restart.
    const seenUrls = new Set(streams.map((stream) => stream.url))
    const seenIds = new Set(streams.map((stream) => stream.id))
    const merged = [...streams]
    let added = 0

    for (const stream of result.streams) {
      if (seenUrls.has(stream.url)) continue

      const id = seenIds.has(stream.id) ? newStreamId() : stream.id
      seenUrls.add(stream.url)
      seenIds.add(id)
      merged.push({ ...stream, id })
      added += 1
    }

    setStreams(merged)

    let message = t('settings.notice.imported', { count: added })
    // Two reasons to ignore an entry: the file itself was malformed (already
    // counted by the main process) or the library already holds that URL.
    const skipped = result.skipped + (result.streams.length - added)
    if (skipped > 0) {
      message += ` ${t('settings.notice.importSkipped', { count: skipped })}`
    }

    setNotice(message)
  }

  const resetLayout = (): void => {
    setTileSizes({})
    void window.api.resetWindowLayout()
  }

  const handleGridAction = useEffectEvent((action: GridWindowAction) => {
    switch (action.type) {
      case 'ratio':
        setAspectRatios((current) =>
          current[action.id] === action.ratio ? current : { ...current, [action.id]: action.ratio }
        )
        break
      case 'solo':
        soloStream(action.id)
        break
      case 'stop': {
        const stream = streams.find((item) => item.id === action.id)
        if (stream) {
          invalidateProbeCache(stream.url)
          setAvailability(stream.url, 'checking')
        }
        stopStream(action.id)
        break
      }
      case 'detach': {
        const stream = streams.find((item) => item.id === action.id)
        if (stream) void detachStream(stream)
        break
      }
      case 'resize':
        setTileSizes((current) => ({ ...current, [action.id]: action.size }))
        break
      case 'reorder':
        reorderStream(action.targetId, action.id)
        break
      case 'fit':
        setTileSizes((current) => ({
          ...current,
          ...Object.fromEntries(liveIds.map((id) => [id, action.size]))
        }))
        break
      case 'reset':
        resetLayout()
        break
      case 'stopAll':
        stopAllRunning()
        break
    }
  })

  useEffect(() => {
    const offClosed = window.api.onGridWindowClosed((returned) => {
      setLiveFloating(false)
      if (returned) setView('live')
    })
    const offAction = window.api.onGridWindowAction((event) => handleGridAction(event))
    return () => {
      offClosed()
      offAction()
    }
  }, [])

  // In theater mode the window is fullscreen, so refit the tiles to it.
  useEffect(() => {
    if (theater) {
      const frame = requestAnimationFrame(() => autoFitLiveGrid())
      return () => cancelAnimationFrame(frame)
    }
    // Leaving theater: restore the tile sizes we had before.
    if (preTheaterSizes.current) {
      setTileSizes(preTheaterSizes.current)
      preTheaterSizes.current = null
    }
    return undefined
  }, [theater, autoFitLiveGrid, setTileSizes])

  return (
    <main
      className={`app${theater ? ' is-theater' : ''}`}
      onMouseMove={
        theater
          ? () => {
              setTheaterHot(true)
              if (theaterHotTimer.current) clearTimeout(theaterHotTimer.current)
              theaterHotTimer.current = setTimeout(() => setTheaterHot(false), 2000)
            }
          : undefined
      }
    >
      <div className="view-frame">
        {!theater && (
        <TopBar
          broadcast={broadcast}
          view={view}
          onSelectView={setView}
          onOpenSettings={() => {
            setNotice('')
            setSettingsOpen(true)
          }}
        />
        )}

        {theater && (
          <button
            className={`theater-exit${theaterHot ? ' is-hot' : ''}`}
            type="button"
            onClick={() => {
              setTheater(false)
              void window.api.setMainFullscreen(false)
            }}
            title={t('live.theaterExit')}
            aria-label={t('live.theaterExit')}
          >
            <Icon name="exitFullscreen" size={16} />
            <span>{t('live.theaterExit')}</span>
          </button>
        )}

        <div className="view-pane">
          <section className="workspace" hidden={view !== 'library'}>
            <div className="section-heading">
              <div>
                <h2>{t('library.title')}</h2>
                <p>{t('library.count', { count: streams.length })}</p>
              </div>

              <div className="library-actions">
                {streams.length > 0 && (
                  <>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={selectAllAvailable}
                      title={t('library.selectAllHint')}
                      aria-label={t('library.selectAllHint')}
                    >
                      <Icon name="check" size={14} />
                      <span>{t('library.selectAll')}</span>
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => setSelectedIds([])}
                      title={t('library.clearSelectionHint')}
                      aria-label={t('library.clearSelectionHint')}
                    >
                      <Icon name="close" size={14} />
                      <span>{t('library.clearSelection')}</span>
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={refreshAvailability}
                      title={t('library.refreshHint')}
                      aria-label={t('library.refreshHint')}
                    >
                      <Icon name="refresh" size={14} />
                      <span>{t('library.refresh')}</span>
                    </button>
                  </>
                )}
                <button
                  className="primary-button"
                  type="button"
                  onClick={() => setStreamDialog({ mode: 'add' })}
                >
                  + {t('header.addStream')}
                </button>
              </div>
            </div>

            {/* Launch row under the heading: the row is permanent while streams
            exist (launch buttons disabled with an empty selection), so the
            heading buttons and the list never move. */}
            {streams.length > 0 && (
              <div className="selection-bar">
                <span className="selection-count">
                  {t('library.selectedCount', { count: selectedIds.length })}
                </span>
                <button
                  className="primary-button"
                  type="button"
                  disabled={selectedAvailableCount === 0}
                  onClick={() => startStreams(selectedIds)}
                >
                  <Icon name="play" size={14} />
                  <span>{t('library.launchLive')}</span>
                </button>
                <button
                  className="secondary-button"
                  type="button"
                  disabled={selectedAvailableCount === 0}
                  onClick={() => void startAsMiniatures(selectedIds)}
                  title={t('library.launchMiniHint')}
                >
                  <Icon name="detach" size={14} />
                  <span>{t('library.launchMini')}</span>
                </button>
                <button
                  className="secondary-button"
                  type="button"
                  disabled={selectedAvailableCount === 0}
                  onClick={() => void startAsGrid(selectedIds)}
                  title={t('library.launchMiniGridHint')}
                >
                  <Icon name="grid" size={14} />
                  <span>{t('library.launchMiniGrid')}</span>
                </button>
              </div>
            )}

            {streams.length === 0 ? (
              <EmptyState />
            ) : (
              <div className="library-list" ref={libraryListRef}>
                {streams.map((stream) => (
                  <LibraryRow
                    key={stream.id}
                    stream={stream}
                    probing={view === 'library'}
                    running={runningIds.includes(stream.id)}
                    detached={detachedIds.includes(stream.id)}
                    selected={selectedIds.includes(stream.id)}
                    iceServers={iceServers}
                    refreshTick={availabilityTick}
                    onSelect={(id, selected) =>
                      setSelectedIds((current) =>
                        selected ? [...current, id] : current.filter((item) => item !== id)
                      )
                    }
                    onToggle={toggleFromLibrary}
                    onDetach={(item) => void detachStream(item)}
                    onEdit={(item) => setStreamDialog({ mode: 'edit', stream: item })}
                    onRemove={requestRemoval}
                    onDragStart={() => setDraggedId(stream.id)}
                    onDragEnd={() => setDraggedId(null)}
                    onDrop={() => reorderStream(stream.id)}
                  />
                ))}
              </div>
            )}
          </section>

          <section className="workspace" hidden={view !== 'live'}>
            <div className="section-heading">
              <div>
                <h2>{t('live.title')}</h2>
                <p>{t('live.count', { count: liveIds.length })}</p>
              </div>

              <div className="live-toolbar">
                <LiveStreamPicker
                  visible={view === 'live'}
                  streams={streams}
                  selectedIds={liveIds}
                  iceServers={iceServers}
                  onChange={changeLiveSelection}
                />
                <button
                  className="secondary-button"
                  type="button"
                  disabled={!liveFloating && !liveIds.length}
                  onClick={() =>
                    liveFloating ? void window.api.closeGridWindow(true) : void openFloatingGrid()
                  }
                >
                  <Icon name={liveFloating ? 'back' : 'detach'} size={14} />
                  {t(liveFloating ? 'stream.detached.return' : 'live.float')}
                </button>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => {
                    preTheaterSizes.current = tileSizes
                    setTheater(true)
                    void window.api.setMainFullscreen(true)
                  }}
                  title={t('live.theater')}
                  aria-label={t('live.theater')}
                >
                  <Icon name="fullscreen" size={14} />
                  <span>{t('live.theater')}</span>
                </button>
                {liveIds.length > 0 && (
                  <>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={autoFitLiveGrid}
                      disabled={liveFloating}
                      title={t('live.fitHint')}
                      aria-label={t('live.fitHint')}
                    >
                      <Icon name="grid" size={14} />
                      <span>{t('live.fit')}</span>
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={resetLayout}
                      title={t('live.resetHint')}
                      aria-label={t('live.resetHint')}
                    >
                      <Icon name="refresh" size={14} />
                      <span>{t('live.reset')}</span>
                    </button>
                    <button
                      className="secondary-button danger"
                      type="button"
                      onClick={stopAllRunning}
                    >
                      <Icon name="stop" size={13} />
                      <span>{t('live.stopAll')}</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            {liveFloating ? (
              <div className="empty-state">
                <Icon name="detach" size={32} />
                <h2>{t('live.floating')}</h2>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => void window.api.closeGridWindow(true)}
                >
                  {t('stream.detached.return')}
                </button>
              </div>
            ) : liveIds.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">
                  <Icon name="play" size={26} />
                </div>
                <h2>{t('live.empty.title')}</h2>
                <p>{t('live.empty.body')}</p>
                <button className="primary-button" type="button" onClick={() => setView('library')}>
                  {t('live.empty.action')}
                </button>
              </div>
            ) : (
              <LiveGrid
                gridRef={liveGridRef}
                streams={liveStreams}
                active
                soloId={unmutedIds.length === 1 ? unmutedIds[0] : null}
                iceServers={iceServers}
                onStop={stopStream}
                onDetach={(stream) => void detachStream(stream)}
                onReturn={(id) => void window.api.returnToApp(id)}
                onAudioChange={updateAudio}
                onSolo={soloStream}
                onAspectRatio={(id, ratio) =>
                  setAspectRatios((current) => ({ ...current, [id]: ratio }))
                }
                onResize={(id, size) => setTileSizes((current) => ({ ...current, [id]: size }))}
                onReorder={(id, targetId) => reorderStream(targetId, id)}
              />
            )}
          </section>

          <BroadcastPage
            visible={view === 'broadcast'}
            iceServers={iceServers}
            broadcast={broadcast}
          />
        </div>
      </div>
      <Footer version={appState.version} update={update} />

      <SettingsDialog
        open={settingsOpen}
        ice={ice}
        notice={notice}
        update={update}
        updateNotice={updateNotice}
        onClose={() => setSettingsOpen(false)}
        onIceChange={setIce}
        onExport={() => void exportStreams()}
        onImport={() => void importStreams()}
        onUpdateChannelChange={(channel) => {
          setUpdateNotice('')
          void window.api.setUpdateChannel(channel).catch(() => {
            setUpdateNotice(t('settings.updates.saveFailed'))
          })
        }}
        onCheckUpdate={() => {
          setUpdateNotice('')
          void window.api.checkForUpdate().catch(() => {
            setUpdateNotice(t('settings.updates.failed'))
          })
        }}
      />

      {pendingRemoval && (
        <ConfirmDialog
          title={t('stream.delete.title')}
          message={t('stream.delete.message', { name: pendingRemoval.name })}
          confirmLabel={t('stream.delete.confirm')}
          cancelLabel={t('form.cancel')}
          onCancel={() => setPendingRemoval(null)}
          onConfirm={confirmRemoval}
        />
      )}

      {streamDialog && (
        <StreamFormDialog
          stream={streamDialog.mode === 'edit' ? streamDialog.stream : null}
          onClose={() => setStreamDialog(null)}
          onSave={saveStream}
        />
      )}
    </main>
  )
}
