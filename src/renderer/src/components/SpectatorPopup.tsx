import { useEffect, useMemo, useState } from 'react'
import type { AudioState, SpectatorWindowStream } from '@shared/types'
import { useI18n } from '../i18n'
import { DEFAULT_ICE_CONFIG, parseIceConfig, toIceServers } from '../lib/ice'
import { DEFAULT_AUDIO, readJson, STORAGE_KEYS } from '../lib/storage'
import { Icon } from './Icon'
import { SpectatorGrid } from './SpectatorGrid'

export function SpectatorPopup({ params }: { params: URLSearchParams }): React.JSX.Element {
  const { t } = useI18n()
  const [streams, setStreams] = useState<SpectatorWindowStream[]>([])
  const [pinned, setPinned] = useState(params.get('spectatorPinned') !== '0')
  const [fullscreen, setFullscreen] = useState(false)
  const [clickThrough, setClickThrough] = useState(false)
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
    const unsubscribe = window.api.onSpectatorWindowStreams((next) => {
      received = true
      if (active) setStreams(next)
    })
    void window.api.getSpectatorWindowStreams().then((next) => {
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
    void window.api.spectatorWindowAction({ type: 'stop', id })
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
    void window.api.spectatorWindowAction({ type: 'solo', id })
  }

  const updateAspectRatio = (id: string, ratio: number): void => {
    setStreams((current) =>
      current.map((stream) => (stream.id === id ? { ...stream, aspectRatio: ratio } : stream))
    )
    void window.api.spectatorWindowAction({ type: 'ratio', id, ratio })
  }

  return (
    <main className="popup-app spectator-popup">
      <header className="spectator-popup-toolbar">
        <strong>{t('tabs.spectator')}</strong>
        {clickThrough ? (
          <div className="spectator-popup-lock" title={t('stream.lockedHint')}>
            <Icon name="lock" size={13} />
            {t('stream.locked')}
          </div>
        ) : (
          <div className="popup-window-actions">
            <button
              onClick={() => void window.api.closeSpectatorWindow(true)}
              title={t('stream.detached.return')}
              aria-label={t('stream.detached.return')}
            >
              <Icon name="back" size={15} />
            </button>
            <button
              className={pinned ? 'active' : ''}
              onClick={() => {
                setPinned(!pinned)
                void window.api.setSpectatorWindowPinned(!pinned)
              }}
              title={t(pinned ? 'stream.unpin' : 'stream.pin')}
              aria-label={t(pinned ? 'stream.unpin' : 'stream.pin')}
              aria-pressed={pinned}
            >
              <Icon name="pin" size={15} />
            </button>
            <button
              onClick={() => void window.api.toggleSpectatorWindowFullscreen()}
              title={t(fullscreen ? 'stream.exitFullscreen' : 'stream.fullscreen')}
              aria-label={t(fullscreen ? 'stream.exitFullscreen' : 'stream.fullscreen')}
            >
              <Icon name={fullscreen ? 'exitFullscreen' : 'fullscreen'} size={15} />
            </button>
            <button
              className="popup-close"
              onClick={() => void window.api.closeSpectatorWindow(false)}
              title={t('stream.closeWindow')}
              aria-label={t('stream.closeWindow')}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        )}
      </header>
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
    </main>
  )
}
