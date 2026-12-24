import { useEffect, useState } from 'react'
import type { UpdateChannel, UpdateState } from '@shared/types'
import { useI18n } from '../i18n'
import type { IceConfig } from '../lib/ice'
import { Icon } from './Icon'

type SettingsDialogProps = {
  open: boolean
  ice: IceConfig
  notice: string
  update: UpdateState | null
  updateNotice: string
  onClose: () => void
  onIceChange: (config: IceConfig) => void
  onExport: () => void
  onImport: () => void
  onUpdateChannelChange: (channel: UpdateChannel) => void
  onCheckUpdate: () => void
}

export function SettingsDialog({
  open,
  ice,
  notice,
  update,
  updateNotice,
  onClose,
  onIceChange,
  onExport,
  onImport,
  onUpdateChannelChange,
  onCheckUpdate
}: SettingsDialogProps): React.JSX.Element | null {
  const { t } = useI18n()
  const [kwinNotice, setKwinNotice] = useState('')

  useEffect(() => {
    if (!open) return

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal-panel" role="dialog" aria-modal="true" aria-label={t('settings.title')}>
        <header className="modal-header">
          <h2>{t('settings.title')}</h2>
          <button className="icon-button" onClick={onClose} aria-label={t('settings.close')}>
            <Icon name="close" size={15} />
          </button>
        </header>

        {update && (
          <section className="modal-section">
            <h3>{t('settings.updates.title')}</h3>
            <label className="modal-field">
              <span>{t('settings.updates.channel')}</span>
              <select
                value={update.channel}
                onChange={(event) =>
                  onUpdateChannelChange(event.target.value === 'beta' ? 'beta' : 'stable')
                }
              >
                <option value="stable">{t('settings.updates.stable')}</option>
                <option value="beta">{t('settings.updates.beta')}</option>
              </select>
            </label>
            <p className="modal-hint">{t('settings.updates.hint')}</p>
            <div className="modal-actions update-settings-actions">
              <button
                className="secondary-button"
                type="button"
                disabled={
                  update.checking || update.phase === 'available' || update.phase === 'downloading'
                }
                onClick={onCheckUpdate}
              >
                {t('settings.updates.check')}
              </button>
              {update.phase === 'ready' && (
                <button
                  className="primary-button"
                  type="button"
                  disabled={update.checking}
                  onClick={() => void window.api.installUpdate()}
                >
                  {t('footer.updateRestart', { version: update.version })}
                </button>
              )}
            </div>
            <p className="modal-hint" role="status">
              {updateNotice ||
                (update.error
                  ? t('settings.updates.failed')
                  : update.checking
                    ? t('settings.updates.checking')
                    : update.phase === 'idle'
                      ? t('settings.updates.current')
                      : update.phase === 'ready'
                        ? t('footer.updateRestartHint')
                        : t('footer.updateHint'))}
            </p>
          </section>
        )}

        <section className="modal-section">
          <h3>{t('settings.network.title')}</h3>

          <label className="modal-field">
            <span>{t('settings.network.stun')}</span>
            <input
              value={ice.stun}
              placeholder="stun:stun.example.com:3478"
              onChange={(event) => onIceChange({ ...ice, stun: event.target.value })}
            />
          </label>

          <label className="modal-field">
            <span>{t('settings.network.turn')}</span>
            <input
              value={ice.turn}
              placeholder="turn:turn.example.com:3478"
              onChange={(event) => onIceChange({ ...ice, turn: event.target.value })}
            />
          </label>

          <div className="modal-row">
            <label className="modal-field">
              <span>{t('settings.network.username')}</span>
              <input
                value={ice.username}
                autoComplete="off"
                onChange={(event) => onIceChange({ ...ice, username: event.target.value })}
              />
            </label>

            <label className="modal-field">
              <span>{t('settings.network.password')}</span>
              <input
                type="password"
                value={ice.password}
                autoComplete="off"
                onChange={(event) => onIceChange({ ...ice, password: event.target.value })}
              />
            </label>
          </div>

          <p className="modal-hint">{t('settings.network.hint')}</p>
        </section>

        <section className="modal-section">
          <h3>{t('settings.data.title')}</h3>
          <div className="modal-actions">
            <button className="secondary-button" onClick={onExport}>
              {t('settings.data.export')}
            </button>
            <button className="secondary-button" onClick={onImport}>
              {t('settings.data.import')}
            </button>
          </div>
          {notice && <p className="modal-notice">{notice}</p>}
        </section>

        <section className="modal-section">
          <h3>{t('settings.kwin.title')}</h3>
          <p className="modal-hint">{t('settings.kwin.hint')}</p>
          <div className="modal-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={() => {
                void window.api.kwinPinRegister().then((ok) => {
                  setKwinNotice(ok ? t('settings.kwin.registered') : t('settings.kwin.unavailable'))
                })
              }}
            >
              {t('settings.kwin.register')}
            </button>
          </div>
          {kwinNotice && <p className="modal-notice" role="status">{kwinNotice}</p>}
        </section>
      </div>
    </div>
  )
}
