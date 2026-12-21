import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AudioState,
  GridWindowKind,
  GridWindowStream,
  GridWindowTileSize,
  Stream
} from '@shared/types'
import { useI18n } from '../i18n'
import { DEFAULT_ICE_CONFIG, parseIceConfig, toIceServers } from '../lib/ice'
import { DEFAULT_AUDIO, readJson, STORAGE_KEYS } from '../lib/storage'
import { Icon } from './Icon'
import { SpectatorGrid } from './SpectatorGrid'
import { LiveGrid } from './LiveGrid'
import { fitLiveTiles } from '../lib/tiles'

export function GridPopup({
  params,
  kind
}: {
  params: URLSearchParams
  kind: GridWindowKind
}): React.JSX.Element {
  const { t } = useI18n()
  const [streams, setStreams] = useState<GridWindowStream[]>([])
  const [pinned, setPinned] = useState(params.get('gridPinned') !== '0')
  const [fullscreen, setFullscreen] = useState(false)
  const [clickThrough, setClickThrough] = useState(false)
  const liveGridRef = useRef<HTMLDivElement>(null)
  const [iceConfig, setIceConfig] = useState(() =>
    readJson(STORAGE_KEYS.ice, parseIceConfig, DEFAULT_ICE_CONFIG)
  )
  const iceServers = useMemo(() => toIceServers(iceConfig), [iceConfig])
  const aspectRatios = useMemo(
    () => Object.fromEntries(streams.map((stream) => [stream.id, stream.aspectRatio])),
    [streams]
  )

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

  const fit = (): void => {
    const grid = liveGridRef.current
    if (!grid) return
    const size = fitLiveTiles(grid, streams)
    if (!size) return
    setStreams((current) => current.map((stream) => ({ ...stream, size })))
    void window.api.gridWindowAction({ type: 'fit', size })
  }

  const reset = (): void => {
    setStreams((current) => current.map((stream) => ({ ...stream, size: undefined })))
    void window.api.gridWindowAction({ type: 'reset' })
  }

  const unmuted = streams.filter((stream) => !stream.audio.muted)

  return (
    <main className="popup-app spectator-popup">
      <header className="spectator-popup-toolbar">
        <strong>{t(kind === 'live' ? 'tabs.live' : 'tabs.spectator')}</strong>
        {clickThrough ? (
          <div className="spectator-popup-lock" title={t('stream.lockedHint')}>
            <Icon name="lock" size={13} />
            {t('stream.locked')}
          </div>
        ) : (
          <div className="popup-window-actions">
            {kind === 'live' && (
              <>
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
              </>
            )}
            <button
              onClick={() => void window.api.closeGridWindow(kind, true)}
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
              onClick={() => void window.api.closeGridWindow(kind, false)}
              title={t('stream.closeWindow')}
              aria-label={t('stream.closeWindow')}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        )}
      </header>
      {kind === 'live' ? (
        <div className="live-popup-workspace">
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
            <div className="spectator-empty">
              <Icon name="grid" size={32} />
              <h3>{t('live.empty.title')}</h3>
              <p>{t('live.chooseInApp')}</p>
            </div>
          )}
        </div>
      ) : (
        <SpectatorGrid
          visible
          streams={streams}
          aspectRatios={aspectRatios}
          iceServers={iceServers}
          getAudio={(id) => streams.find((stream) => stream.id === id)?.audio ?? DEFAULT_AUDIO}
          onAudioChange={updateAudio}
          onSolo={solo}
          onAspectRatio={updateAspectRatio}
          onStop={stop}
          empty={
            <div className="spectator-empty">
              <Icon name="grid" size={32} />
              <h3>{t('spectator.empty')}</h3>
              <p>{t('spectator.chooseInApp')}</p>
            </div>
          }
        />
      )}
    </main>
  )
}
