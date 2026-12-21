import { useEffect, useRef, useState } from 'react'
import type { BroadcastCommand, BroadcastPaths, BroadcastState, CaptureMode } from '@shared/types'
import { BroadcastPreview } from './BroadcastPreview'
import { useI18n, type TranslationKey } from '../i18n'
import { Icon } from './Icon'

const phaseLabels: Record<BroadcastState['phase'], TranslationKey> = {
  unconfigured: 'broadcast.status.unconfigured',
  ready: 'broadcast.status.ready',
  connecting: 'broadcast.status.connecting',
  'waiting-capture': 'broadcast.status.waiting',
  live: 'broadcast.status.live',
  reconnecting: 'broadcast.status.reconnecting',
  stopping: 'broadcast.status.stopping',
  error: 'broadcast.status.error'
}

export function BroadcastPage({
  visible,
  iceServers
}: {
  visible: boolean
  iceServers: RTCIceServer[]
}): React.JSX.Element {
  const { t } = useI18n()
  const [state, setState] = useState<BroadcastState | null>(null)
  const [draft, setDraft] = useState<BroadcastPaths | null>(null)
  const [pending, setPending] = useState(false)
  const [localError, setLocalError] = useState('')
  const [profileChoice, setProfileChoice] = useState<string | null>(null)
  const [collectionChoice, setCollectionChoice] = useState<string | null>(null)
  const initialized = useRef(false)

  useEffect(() => {
    let active = true
    let received = false
    const unsubscribe = window.api.onBroadcastState((next) => {
      received = true
      if (active) setState(next)
    })
    void window.api
      .getBroadcastState()
      .then((next) => {
        if (active && !received) setState(next)
      })
      .catch(() => {
        if (active) setLocalError(t('broadcast.status.error'))
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [t])

  useEffect(() => {
    if (!visible || initialized.current || !state?.supported) return
    initialized.current = true
    void window.api
      .broadcastCommand({ type: 'refresh' })
      .then(setState)
      .catch(() => {
        setLocalError(t('broadcast.status.error'))
      })
  }, [visible, state?.supported, t])

  const paths = draft ?? state?.paths
  const active =
    state !== null &&
    ['connecting', 'waiting-capture', 'live', 'reconnecting', 'stopping'].includes(state.phase)
  const busy = pending || state?.busy === true
  const pathsChanged =
    paths &&
    state &&
    (paths.obsConfig !== state.paths.obsConfig || paths.obsInstall !== state.paths.obsInstall)
  const canStart =
    state?.configured &&
    (state.captureMode === 'any_fullscreen' ||
      (state.captureMode === 'window' &&
        state.selected &&
        state.windows.some((candidate) => candidate.value === state.selected)))
  const profile =
    [profileChoice, state?.profile, state?.activeProfile].find((id) =>
      state?.profiles.some((item) => item.id === id)
    ) ??
    state?.profiles[0]?.id ??
    ''
  const collection =
    [collectionChoice, state?.collection, state?.activeCollection].find((id) =>
      state?.collections.some((item) => item.id === id)
    ) ??
    state?.collections[0]?.id ??
    ''

  const run = async (command: BroadcastCommand): Promise<void> => {
    setPending(true)
    setLocalError('')
    try {
      if (command.type === 'import' && pathsChanged && paths) {
        const saved = await window.api.broadcastCommand({ type: 'paths', paths })
        setState(saved)
        if (saved.error) {
          setLocalError(saved.error || t('broadcast.status.error'))
          return
        }
        setDraft(null)
        setProfileChoice(null)
        setCollectionChoice(null)
        command = { type: 'import' }
      }
      const next = await window.api.broadcastCommand(command)
      setState(next)
      if (command.type === 'paths') {
        setDraft(null)
        setProfileChoice(null)
        setCollectionChoice(null)
      }
    } catch {
      setLocalError(t('broadcast.status.error'))
    } finally {
      setPending(false)
    }
  }

  const chooseFolder = async (kind: keyof BroadcastPaths): Promise<void> => {
    if (!paths) return
    try {
      const chosen = await window.api.chooseBroadcastFolder(kind)
      if (chosen) setDraft({ ...paths, [kind]: chosen })
    } catch {
      setLocalError(t('broadcast.status.error'))
    }
  }

  return (
    <section className="workspace broadcast-workspace" hidden={!visible}>
      <div className="section-heading">
        <div>
          <h2>{t('broadcast.title')}</h2>
          <p>{t('broadcast.subtitle')}</p>
        </div>
      </div>

      {state && !state.supported && <p className="modal-notice">{t('broadcast.unsupported')}</p>}
      {!state && <p className="modal-hint">{localError || t('broadcast.busy')}</p>}
      {state?.supported && paths && (
        <div className="broadcast-content">
          <section className="broadcast-card">
            <h3>{t('broadcast.configuration')}</h3>
            <div className="modal-field">
              <label htmlFor="broadcast-obs-config">
                <span>{t('broadcast.obsConfig')}</span>
              </label>
              <div className="broadcast-path">
                <input
                  id="broadcast-obs-config"
                  value={paths.obsConfig}
                  disabled={active || busy}
                  onChange={(event) => setDraft({ ...paths, obsConfig: event.target.value })}
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={active || busy}
                  onClick={() => void chooseFolder('obsConfig')}
                >
                  {t('broadcast.browse')}
                </button>
              </div>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-obs-install">
                <span>{t('broadcast.obsInstall')}</span>
              </label>
              <div className="broadcast-path">
                <input
                  id="broadcast-obs-install"
                  value={paths.obsInstall}
                  disabled={active || busy}
                  onChange={(event) => setDraft({ ...paths, obsInstall: event.target.value })}
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={active || busy}
                  onClick={() => void chooseFolder('obsInstall')}
                >
                  {t('broadcast.browse')}
                </button>
              </div>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={!pathsChanged || active || busy}
                onClick={() => void run({ type: 'paths', paths })}
              >
                {t('broadcast.savePaths')}
              </button>
            </div>
            <div className="modal-field">
              <span>{t('broadcast.profileSelect')}</span>
              <select
                aria-label={t('broadcast.profileSelect')}
                value={profile}
                disabled={busy || !!pathsChanged || !state.profiles.length}
                onChange={(event) => setProfileChoice(event.target.value)}
              >
                <option value="" disabled>
                  {t('broadcast.chooseProfile')}
                </option>
                {state.profiles.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="modal-field">
              <span>{t('broadcast.collectionSelect')}</span>
              <select
                aria-label={t('broadcast.collectionSelect')}
                value={collection}
                disabled={busy || !!pathsChanged || !state.collections.length}
                onChange={(event) => setCollectionChoice(event.target.value)}
              >
                <option value="" disabled>
                  {t('broadcast.chooseCollection')}
                </option>
                {state.collections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={busy || state.phase === 'stopping'}
                onClick={() =>
                  void run({
                    type: 'import',
                    profile: profile || undefined,
                    collection: collection || undefined
                  })
                }
              >
                <Icon name="refresh" size={15} />
                {t('broadcast.import')}
              </button>
            </div>
            {state.profile && (
              <p className="modal-hint">
                {t('broadcast.profile', {
                  profile:
                    state.profiles.find((item) => item.id === state.profile)?.label ||
                    state.profile,
                  collection:
                    state.collections.find((item) => item.id === state.collection)?.label ||
                    state.collection ||
                    ''
                })}
              </p>
            )}
          </section>

          <section className="broadcast-card">
            <h3>{t('broadcast.capture')}</h3>
            <label className="modal-field">
              <span>{t('broadcast.captureMode')}</span>
              <select
                value={state.captureMode ?? 'window'}
                disabled={active || busy || !state.configured || !!pathsChanged}
                onChange={(event) =>
                  void run({ type: 'mode', mode: event.target.value as CaptureMode })
                }
              >
                <option value="any_fullscreen">{t('broadcast.captureFullscreen')}</option>
                <option value="window">{t('broadcast.captureSpecificWindow')}</option>
              </select>
            </label>
            <div className="modal-field">
              <label htmlFor="broadcast-window">
                <span>{t('broadcast.window')}</span>
              </label>
              <div className="broadcast-path">
                <select
                  id="broadcast-window"
                  value={state.selected || ''}
                  disabled={
                    active ||
                    busy ||
                    !state.configured ||
                    state.captureMode !== 'window' ||
                    !state.windows.length ||
                    !!pathsChanged
                  }
                  onChange={(event) => void run({ type: 'select', window: event.target.value })}
                >
                  <option value="" disabled>
                    {t('broadcast.chooseWindow')}
                  </option>
                  {state.windows.map((capture) => (
                    <option key={capture.value} value={capture.value}>
                      {capture.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={active || busy || !!pathsChanged}
                  onClick={() => void run({ type: 'refresh' })}
                >
                  <Icon name="refresh" size={15} />
                  {t('broadcast.refresh')}
                </button>
              </div>
            </div>
            {state.captureMode === 'any_fullscreen' && (
              <p className="modal-hint">{t('broadcast.fullscreenHint')}</p>
            )}
            <button
              type="button"
              className={active ? 'secondary-button danger' : 'primary-button'}
              disabled={
                busy || state.phase === 'stopping' || (!active && (!canStart || !!pathsChanged))
              }
              onClick={() => void run({ type: active ? 'stop' : 'start' })}
            >
              <Icon name={active ? 'stop' : 'play'} size={15} />
              {t(active ? 'broadcast.stop' : 'broadcast.start')}
            </button>
            <p className="broadcast-status" role="status">
              <span
                className={`availability-dot ${state.phase === 'live' ? 'online' : active ? 'checking' : 'offline'}`}
              />
              {t(busy ? 'broadcast.busy' : phaseLabels[state.phase])}
            </p>
            {(localError || state.error) && (
              <p className="form-error" role="alert">
                {localError || state.error}
              </p>
            )}
            {state.warning && <p className="modal-hint">{state.warning}</p>}
            {state.obsVersion && <p className="modal-hint">OBS {state.obsVersion}</p>}
          </section>
          <BroadcastPreview state={state} visible={visible} iceServers={iceServers} />
        </div>
      )}
    </section>
  )
}
