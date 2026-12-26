import { useEffect, useMemo, useRef, useState } from 'react'
import type { AudioState, GridWindowStream, GridWindowTileSize, Stream } from '@shared/types'
import { useI18n } from '../i18n'
import { DEFAULT_ICE_CONFIG, parseIceConfig, toIceServers } from '../lib/ice'
import { readJson, STORAGE_KEYS } from '../lib/storage'
import { Icon } from './Icon'
import { LiveGrid } from './LiveGrid'
import { fitLiveTiles } from '../lib/tiles'

export function GridPopup({ params }: { params: URLSearchParams }): React.JSX.Element {
  const { t } = useI18n()
  const [streams, setStreams] = useState<GridWindowStream[]>([])
  const [pinned, setPinned] = useState(params.get('gridPinned') !== '0')
  const [fullscreen, setFullscreen] = useState(false)
  const [clickThrough, setClickThrough] = useState(false)
  const liveGridRef = useRef<HTMLDivElement>(null)
  const workspaceRef = useRef<HTMLDivElement>(null)
  const [iceConfig, setIceConfig] = useState(() =>
    readJson(STORAGE_KEYS.ice, parseIceConfig, DEFAULT_ICE_CONFIG)
  )
  const iceServers = useMemo(() => toIceServers(iceConfig), [iceConfig])

  useEffect(() => {
    let active = true
    let received = false
    const unsubscribe = window.api.onGridWindowStreams((next) => {
      received = true
      if (active) setStreams(next)
    })
    void window.api.getGridWindowStreams().then((next) => {
      if (active && !received) setStreams(next)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => window.api.onStreamWindowPointerMode(setClickThrough), [])
  useEffect(() => window.api.onStreamWindowFullscreen(setFullscreen), [])

  // Report the window size the content needs so main can grow the window
  // instead of showing scrollbars.
  useEffect(() => {
    const el = workspaceRef.current
    if (!el) return
    const report = (): void => {
      const toolbar = el.parentElement?.querySelector('header')
      const dw = el.scrollWidth - el.clientWidth
      const dh = el.scrollHeight - el.clientHeight
      // Only the missing space is reported, so growing converges instead of
      // looping (+22 covers the workspace and card paddings).
      if (dw <= 0 && dh <= 0) return
      void window.api.gridWindowFit({
        width: el.clientWidth + Math.max(dw, 0) + 22,
        height: el.clientHeight + Math.max(dh, 0) + 22 + (toolbar?.offsetHeight ?? 34)
      })
    }
    const observer = new ResizeObserver(report)
    observer.observe(el)
    report()
    return () => observer.disconnect()
  }, [streams])

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === STORAGE_KEYS.ice) setIceConfig(parseIceConfig(event.newValue))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const updateAudio = (id: string, audio: AudioState): void => {
    setStreams((current) =>
      current.map((stream) => (stream.id === id ? { ...stream, audio } : stream))
    )
    void window.api.updateStreamAudio(id, audio)
  }

  const stop = (id: string): void => {
    setStreams((current) => current.filter((stream) => stream.id !== id))
    void window.api.gridWindowAction({ type: 'stop', id })
  }

  const solo = (id: string): void => {
    setStreams((current) =>
      current.map((stream) => ({
        ...stream,
        audio:
          stream.id === id
            ? { volume: stream.audio.volume || 40, muted: false }
            : { ...stream.audio, muted: true }
      }))
    )
    void window.api.gridWindowAction({ type: 'solo', id })
  }

  const updateAspectRatio = (id: string, ratio: number): void => {
    setStreams((current) =>
      current.map((stream) => (stream.id === id ? { ...stream, aspectRatio: ratio } : stream))
    )
    void window.api.gridWindowAction({ type: 'ratio', id, ratio })
  }

  const resizeTile = (id: string, size: GridWindowTileSize): void => {
    setStreams((current) =>
      current.map((stream) => (stream.id === id ? { ...stream, size } : stream))
    )
    void window.api.gridWindowAction({ type: 'resize', id, size })
  }

  const reorderTile = (id: string, targetId: string): void => {
    setStreams((current) => {
      const from = current.findIndex((stream) => stream.id === id)
      const to = current.findIndex((stream) => stream.id === targetId)
      if (from < 0 || to < 0 || from === to) return current
      const next = [...current]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
    void window.api.gridWindowAction({ type: 'reorder', id, targetId })
  }

  // Number of tiles on the first row = the current arrangement, kept by fit.
  const currentColumns = (grid: HTMLElement): number => {
    const tiles = Array.from(grid.children) as HTMLElement[]
    if (!tiles.length) return 1
    const top = tiles[0].offsetTop
    let count = 0
    for (const tile of tiles) {
      if (tile.offsetTop !== top) break
      count++
    }
    return Math.max(1, count)
  }

  const fit = (): void => {
    const grid = liveGridRef.current
    if (!grid) return
    const size = fitLiveTiles(grid, streams, currentColumns(grid))
    if (!size) return
    setStreams((current) => current.map((stream) => ({ ...stream, size })))
    void window.api.gridWindowAction({ type: 'fit', size })
    // Once the tiles are adapted, trim the window to their real extent so no
    // empty band is left on the side the fit did not use. The timeout waits
    // for React to render the new tile sizes before measuring.
    setTimeout(() => {
      const tiles = Array.from(grid.children) as HTMLElement[]
      let naturalWidth = 0
      let rowTop = Number.NaN
      let rowLeft = Number.NaN
      let rowRight = Number.NaN
      for (const tile of tiles) {
        if (tile.offsetTop !== rowTop) {
          if (!Number.isNaN(rowLeft))
            naturalWidth = Math.max(naturalWidth, rowRight - rowLeft)
          rowTop = tile.offsetTop
          rowLeft = tile.offsetLeft
          rowRight = tile.offsetLeft + tile.offsetWidth
        }
        rowRight = Math.max(rowRight, tile.offsetLeft + tile.offsetWidth)
      }
      if (!Number.isNaN(rowLeft)) naturalWidth = Math.max(naturalWidth, rowRight - rowLeft)
      const toolbar = grid.closest('.grid-popup')?.querySelector('header')
      void window.api.gridWindowFit(
        {
          width: naturalWidth + 60,
          height: grid.offsetHeight + 22 + (toolbar?.offsetHeight ?? 34)
        },
        true
      )
    })
  }

  const reset = (): void => {
    setStreams((current) => current.map((stream) => ({ ...stream, size: undefined })))
    void window.api.gridWindowAction({ type: 'reset' })
  }

  const unmuted = streams.filter((stream) => !stream.audio.muted)

  return (
    <main className="popup-app grid-popup">
      <header className="grid-popup-toolbar">
        <div className="grid-toolbar-drag" />
        {clickThrough ? (
          <div className="grid-popup-lock" title={t('stream.lockedHint')}>
            <Icon name="lock" size={13} />
            {t('stream.locked')}
          </div>
        ) : (
          <div className="popup-window-actions">
            <button
              disabled={!streams.length}
              onClick={fit}
              title={t('live.fitHint')}
              aria-label={t('live.fitHint')}
            >
              <Icon name="grid" size={15} />
            </button>
            <button
              disabled={!streams.length}
              onClick={reset}
              title={t('live.resetHint')}
              aria-label={t('live.resetHint')}
            >
              <Icon name="refresh" size={15} />
            </button>
            <button
              disabled={!streams.length}
              onClick={() => void window.api.gridWindowAction({ type: 'stopAll' })}
              title={t('live.stopAll')}
              aria-label={t('live.stopAll')}
            >
              <Icon name="stop" size={15} />
            </button>
            <button
              onClick={() => void window.api.gridWindowSplit()}
              title={t('grid.split')}
              aria-label={t('grid.split')}
            >
              <Icon name="detach" size={15} />
            </button>
            <button
              onClick={() => void window.api.closeGridWindow(true)}
              title={t('stream.detached.return')}
              aria-label={t('stream.detached.return')}
            >
              <Icon name="back" size={15} />
            </button>
            <button
              className={pinned ? 'active' : ''}
              onClick={() => {
                setPinned(!pinned)
                void window.api.setGridWindowPinned(!pinned)
              }}
              title={t(pinned ? 'stream.unpin' : 'stream.pin')}
              aria-label={t(pinned ? 'stream.unpin' : 'stream.pin')}
              aria-pressed={pinned}
            >
              <Icon name="pin" size={15} />
            </button>
            <button
              onClick={() => void window.api.toggleGridWindowFullscreen()}
              title={t(fullscreen ? 'stream.exitFullscreen' : 'stream.fullscreen')}
              aria-label={t(fullscreen ? 'stream.exitFullscreen' : 'stream.fullscreen')}
            >
              <Icon name={fullscreen ? 'exitFullscreen' : 'fullscreen'} size={15} />
            </button>
            <button
              className="popup-close"
              onClick={() => void window.api.closeGridWindow(false)}
              title={t('stream.closeWindow')}
              aria-label={t('stream.closeWindow')}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        )}
      </header>
      <div className="live-popup-workspace" ref={workspaceRef}>
        {streams.length ? (
          <LiveGrid
            gridRef={liveGridRef}
            streams={streams}
            active
            soloId={unmuted.length === 1 ? unmuted[0].id : null}
            iceServers={iceServers}
            onStop={stop}
            onDetach={(stream: Stream) =>
              void window.api.gridWindowAction({ type: 'detach', id: stream.id })
            }
            onReturn={(id) => void window.api.returnToApp(id)}
            onAudioChange={updateAudio}
            onSolo={solo}
            onAspectRatio={updateAspectRatio}
            onResize={resizeTile}
            onReorder={reorderTile}
          />
        ) : (
          <div className="grid-empty">
            <Icon name="grid" size={32} />
            <h3>{t('live.empty.title')}</h3>
            <p>{t('live.chooseInApp')}</p>
          </div>
        )}
      </div>
    </main>
  )
}
