import { useEffect, useRef, useState } from 'react'
import type { BroadcastState } from '@shared/types'
import { useI18n } from '../i18n'
import { useWhepPlayer } from '../hooks/useWhepPlayer'
import { normalizeStreamUrl } from '../lib/url'

export function BroadcastPreview({
  state,
  visible,
  iceServers
}: {
  state: BroadcastState
  visible: boolean
  iceServers: RTCIceServer[]
}): React.JSX.Element {
  const { t } = useI18n()
  const [enabled, setEnabled] = useState(false)
  const [whep, setWhep] = useState(false)
  const [override, setOverride] = useState<string | null>(null)
  const [image, setImage] = useState<string | null>(null)
  const [failure, setFailure] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)
  const url = override ?? state.whepUrl
  const normalized = normalizeStreamUrl(url) ?? ''
  const localActive = visible && enabled && !whep
  const whepActive =
    visible &&
    enabled &&
    whep &&
    !!normalized &&
    ['connecting', 'waiting-capture', 'live', 'reconnecting'].includes(state.phase)
  const { status, error, retry } = useWhepPlayer({
    url: normalized,
    active: whepActive,
    iceServers,
    videoRef
  })

  useEffect(() => {
    if (!localActive) return
    let active = true
    const unsubscribe = window.api.onBroadcastPreview((frame) => {
      if (active) setImage(frame)
    })
    void window.api
      .broadcastCommand({ type: 'preview', enabled: true })
      .then((next) => {
        if (active && next.error) setFailure(t('broadcast.previewError'))
      })
      .catch(() => {
        if (active) setFailure(t('broadcast.previewError'))
      })
    return () => {
      active = false
      unsubscribe()
      void window.api.broadcastCommand({ type: 'preview', enabled: false }).catch(() => undefined)
    }
  }, [localActive, t])

  return (
    <section className="broadcast-card">
      <h3>{t('broadcast.preview')}</h3>
      <div className="preview-switches">
        <label className="broadcast-switch">
          <input
            type="checkbox"
            role="switch"
            checked={enabled}
            onChange={(event) => {
              setEnabled(event.target.checked)
              setImage(null)
              setFailure('')
            }}
          />{' '}
          {t('broadcast.previewEnable')}
        </label>
        <label className="broadcast-switch">
          <input
            type="checkbox"
            role="switch"
            checked={whep}
            onChange={(event) => {
              setWhep(event.target.checked)
              setImage(null)
              setFailure('')
            }}
          />{' '}
          {t('broadcast.previewWhep')}
        </label>
      </div>
      {whep && (
        <label className="modal-field">
          <span>{t('broadcast.previewUrl')}</span>
          <input value={url} onChange={(event) => setOverride(event.target.value)} />
        </label>
      )}
      {enabled && (
        <div className="broadcast-preview">
          {whep ? (
            <video ref={videoRef} autoPlay playsInline muted hidden={!whepActive} />
          ) : localActive && image ? (
            <img src={`data:image/bmp;base64,${image}`} alt={t('broadcast.preview')} />
          ) : null}
          {whep && (!whepActive || status !== 'live') && (
            <p className="modal-hint">
              {error ? t('broadcast.previewError') : t('broadcast.previewWaiting')}
            </p>
          )}
          {!whep && !image && (
            <p className="modal-hint">{failure || t('broadcast.previewWaiting')}</p>
          )}
        </div>
      )}
      {whep && enabled && error && (
        <button className="secondary-button" onClick={retry}>
          {t('stream.retry')}
        </button>
      )}
      {enabled && <p className="modal-hint">{t('broadcast.previewMuted')}</p>}
    </section>
  )
}
