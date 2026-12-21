import type { CaptureMode } from '@shared/types'
import type { BroadcastModel } from '../hooks/useBroadcast'
import { useI18n } from '../i18n'
import { BroadcastControls } from './BroadcastControls'
import { BroadcastPreview } from './BroadcastPreview'
import { Icon } from './Icon'

export function BroadcastPage({
  visible,
  iceServers,
  broadcast
}: {
  visible: boolean
  iceServers: RTCIceServer[]
  broadcast: BroadcastModel
}): React.JSX.Element {
  const { t } = useI18n()
  const {
    state,
    paths,
    active,
    busy,
    pathsChanged,
    localError,
    profile,
    collection,
    scenes,
    scene,
    autoImport,
    run,
    changeSelection,
    chooseFolder,
    setDraft,
    setAutoImport
  } = broadcast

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
                disabled={
                  busy || !!pathsChanged || !state.profiles.length || state.phase === 'stopping'
                }
                onChange={(event) => changeSelection('profile', event.target.value)}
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
                disabled={
                  busy || !!pathsChanged || !state.collections.length || state.phase === 'stopping'
                }
                onChange={(event) => changeSelection('collection', event.target.value)}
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
            <div className="modal-field">
              <span>{t('broadcast.sceneSelect')}</span>
              <select
                aria-label={t('broadcast.sceneSelect')}
                value={scene}
                disabled={busy || pathsChanged || !scenes.length || state.phase === 'stopping'}
                onChange={(event) => changeSelection('scene', event.target.value)}
              >
                <option value="" disabled>
                  {t('broadcast.chooseScene')}
                </option>
                {scenes.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="modal-actions broadcast-import-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={
                  busy ||
                  state.phase === 'stopping' ||
                  (!pathsChanged && (!profile || !collection || !scene))
                }
                onClick={() =>
                  void run({
                    type: 'import',
                    profile: profile || undefined,
                    collection: collection || undefined,
                    scene: scene || undefined
                  })
                }
              >
                <Icon name="refresh" size={15} />
                {t('broadcast.import')}
              </button>
              <label className="broadcast-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={autoImport}
                  disabled={busy || state.phase === 'stopping'}
                  onChange={(event) => setAutoImport(event.target.checked)}
                />
                {t('broadcast.autoImport')}
              </label>
              <label className="broadcast-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={state.captureOverride}
                  disabled={active || busy || !state.configured || pathsChanged}
                  onChange={(event) =>
                    void run({ type: 'override', enabled: event.target.checked })
                  }
                />
                {t('broadcast.captureOverride')}
              </label>
              {!state.captureOverride && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={active || busy || pathsChanged}
                  onClick={() => void run({ type: 'refresh' })}
                >
                  <Icon name="refresh" size={15} />
                  {t('broadcast.refresh')}
                </button>
              )}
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
                {state.sceneName &&
                  t('broadcast.importedScene', {
                    scene:
                      state.collections
                        .find((item) => item.id === state.collection)
                        ?.scenes.find((item) => item.id === state.scene)?.label || state.sceneName
                  })}
              </p>
            )}
            {(localError || state.error) && (
              <p className="form-error" role="alert">
                {localError || state.error}
              </p>
            )}
            {state.warning && <p className="modal-hint">{state.warning}</p>}
            {state.obsVersion && <p className="modal-hint">OBS {state.obsVersion}</p>}
          </section>

          {state.captureOverride && (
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
                {state.captureMode !== 'any_fullscreen' && (
                  <label htmlFor="broadcast-window">
                    <span>{t('broadcast.window')}</span>
                  </label>
                )}
                <div className="broadcast-path">
                  {state.captureMode !== 'any_fullscreen' && (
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
                  )}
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
              <BroadcastControls broadcast={broadcast} />
            </section>
          )}
          <BroadcastPreview state={state} visible={visible} iceServers={iceServers} />
        </div>
      )}
    </section>
  )
}
