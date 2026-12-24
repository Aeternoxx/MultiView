import { useEffect, useMemo, useRef, useState } from 'react'
import type { AudioState } from '@shared/types'
import { useI18n, type TranslationKey } from '../i18n'
import { useWhepPlayer } from '../hooks/useWhepPlayer'
import { describeWhepError } from '../lib/errors'
import { DEFAULT_ICE_CONFIG, parseIceConfig, toIceServers } from '../lib/ice'
import { readJson, STORAGE_KEYS } from '../lib/storage'
import type { WhepStatus } from '../lib/whep'
import { AudioControls } from './AudioControls'
import { Icon } from './Icon'
import { StatsPanel } from './StatsPanel'

type PopupAppProps = {
  params: URLSearchParams
}

export function PopupApp({ params }: PopupAppProps): React.JSX.Element {
  const { t } = useI18n()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [hasVideo, setHasVideo] = useState(false)

  const streamId = params.get('streamId') || 'popup'
  const [streamName, setStreamName] = useState(() => params.get('streamName') || 'MultiView')
  const [streamUrl, setStreamUrl] = useState(() => params.get('streamUrl') || '')

  // A library edit reaches the miniature through the main process: follow the
  // new name, and restart playback on the new URL (useWhepPlayer re-runs).
  useEffect(
    () =>
      window.api.onStreamWindowUpdated((update) => {
        if (update.id !== streamId) return
        if (typeof update.name === 'string' && update.name) setStreamName(update.name)
        if (typeof update.url === 'string' && update.url) setStreamUrl(update.url)
        if (typeof update.pinned === 'boolean') setPinned(update.pinned)
      }),
    [streamId]
  )

  const iceServers = useMemo(
    () => toIceServers(readJson(STORAGE_KEYS.ice, parseIceConfig, DEFAULT_ICE_CONFIG)),
    []
  )

  const initialVolume = Number(params.get('streamVolume') ?? 70)

  const [audio, setAudio] = useState<AudioState>({
    volume: Number.isFinite(initialVolume) ? Math.min(100, Math.max(0, initialVolume)) : 70,
    muted: params.get('streamMuted') !== '0'
  })
  const [pinned, setPinned] = useState(params.get('streamPinned') !== '0')
  const [showStats, setShowStats] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [clickThrough, setClickThrough] = useState(false)

  const { status, error, stats, retry } = useWhepPlayer({
    url: streamUrl,
    active: Boolean(streamUrl),
    iceServers,
    videoRef
  })

  useEffect(() => {
    document.title = streamName
  }, [streamName])

  // The whole window is a native drag region, so hover is reported by the main
  // process (see pollStreamWindowHover) instead of relying on mouse events.
  // In fullscreen, the main process only lights the controls when the cursor
  // crosses the top or bottom band, and fades them out again when it rests.
  useEffect(() => window.api.onStreamWindowHover(setHovered), [])

  // The main process turns the window click-through while another application
  // owns the focus. The controls are then unreachable, so they are replaced by
  // a lock badge instead of being shown as if they were clickable.
  useEffect(() => window.api.onStreamWindowPointerMode(setClickThrough), [])

  // The whole window is the fullscreen surface: the page never sees a
  // fullscreenElement of its own, so the main process reports the state.
  useEffect(() => window.api.onStreamWindowFullscreen(setFullscreen), [])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    video.volume = audio.volume / 100
    video.muted = audio.muted
  }, [audio.volume, audio.muted])

  useEffect(() => {
    void window.api.updateStreamAudio(streamId, audio)
  }, [streamId, audio])

  const togglePinned = (): void => {
    const next = !pinned
    setPinned(next)
    void window.api.setStreamWindowPinned(streamId, next)
  }

  const showOverlay = status !== 'live' || !hasVideo

  return (
    <main className="popup-app">
      <div
        className={`popup-player${hovered ? ' is-hovered' : ''}${clickThrough ? ' is-locked' : ''}`}
      >
        <video
          ref={videoRef}
          className="stream-video"
          autoPlay
          playsInline
          muted={audio.muted}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget
            if (video.videoWidth > 0 && video.videoHeight > 0) {
              void window.api.setStreamWindowAspectRatio(
                streamId,
                video.videoWidth / video.videoHeight
              )
            }
          }}
          onLoadedData={() => setHasVideo(true)}
          onEmptied={() => setHasVideo(false)}
        />

        {showOverlay && (
          <div className="player-overlay popup-overlay">
            <span className="video-symbol">
              <Icon
                name={status === 'error' ? 'offline' : 'spinner'}
                size={20}
                className={status === 'error' ? undefined : 'icon-spin'}
              />
            </span>
            <span className="overlay-title">{t(statusKeyFor(status))}</span>
            {error && (
              <p className="player-error" title={error.message}>
                {describeWhepError(error, t)}
              </p>
            )}
            {(status === 'error' || status === 'disconnected') && (
              <button className="overlay-action" onClick={retry}>
                <Icon name="refresh" size={14} />
                {t('stream.retry')}
              </button>
            )}
          </div>
        )}

        {clickThrough ? (
          <div className="popup-lock" role="status" title={t('stream.lockedHint')}>
            <Icon name="lock" size={13} />
            <span>{t('stream.locked')}</span>
          </div>
        ) : (
          <div className="popup-topbar">
            <button
              className="popup-return-button"
              onClick={() => void window.api.returnToApp(streamId)}
            >
              <Icon name="back" size={14} />
              {t('stream.detached.return')}
            </button>

            <div className="popup-window-actions">
              <button
                className={showStats ? 'active' : ''}
                onClick={() => setShowStats((value) => !value)}
                title={t('stream.stats')}
                aria-label={t('stream.stats')}
                aria-pressed={showStats}
              >
                <Icon name="stats" size={15} />
              </button>
              <button
                className={pinned ? 'active' : ''}
                onClick={togglePinned}
                title={pinned ? t('stream.unpin') : t('stream.pin')}
                aria-label={pinned ? t('stream.unpin') : t('stream.pin')}
                aria-pressed={pinned}
              >
                <Icon name="pin" size={15} />
              </button>
              <button
                onClick={() => void window.api.toggleStreamWindowFullscreen(streamId)}
                title={fullscreen ? t('stream.exitFullscreen') : t('stream.fullscreen')}
                aria-label={fullscreen ? t('stream.exitFullscreen') : t('stream.fullscreen')}
              >
                <Icon name={fullscreen ? 'exitFullscreen' : 'fullscreen'} size={15} />
              </button>
              <button
                className="popup-close"
                onClick={() => void window.api.closeStreamWindow(streamId)}
                title={t('stream.closeWindow')}
                aria-label={t('stream.closeWindow')}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          </div>
        )}

        {showStats && <StatsPanel stats={stats} />}

        {!clickThrough && (
          <AudioControls name={streamName} audio={audio} onChange={setAudio} compact />
        )}
      </div>
    </main>
  )
}

function statusKeyFor(status: WhepStatus): TranslationKey {
  switch (status) {
    case 'connecting':
      return 'stream.status.connecting'
    case 'negotiating':
      return 'stream.status.negotiating'
    case 'waiting':
      return 'stream.status.waiting'
    case 'live':
      return 'stream.status.live'
    case 'disconnected':
      return 'stream.status.disconnected'
    case 'error':
      return 'stream.status.error'
    default:
      return 'stream.status.stopped'
  }
}
