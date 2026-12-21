import appLogo from '../../../../resources/icon.png'
import { useI18n } from '../i18n'
import { Icon } from './Icon'
import { BroadcastStatus } from './BroadcastStatus'

type TopBarProps = {
  view: 'library' | 'live' | 'broadcast'
  onSelectView: (view: TopBarProps['view']) => void
  onOpenSettings: () => void
}

export function TopBar({ view, onSelectView, onOpenSettings }: TopBarProps): React.JSX.Element {
  const { t } = useI18n()

  return (
    <header className="topbar">
      <div className="brand">
        <img className="brand-icon" src={appLogo} alt="" />
        <div>
          <h1>MultiView</h1>
          <p>{t('app.tagline')}</p>
        </div>
      </div>

      <nav className="view-tabs topbar-tabs" role="tablist">
        <button
          className={`view-tab${view === 'library' ? ' active' : ''}`}
          type="button"
          role="tab"
          aria-selected={view === 'library'}
          onClick={() => onSelectView('library')}
        >
          {t('tabs.library')}
        </button>
        <button
          className={`view-tab${view === 'live' ? ' active' : ''}`}
          type="button"
          role="tab"
          aria-selected={view === 'live'}
          onClick={() => onSelectView('live')}
        >
          {t('tabs.live')}
        </button>
        <button
          className={`view-tab${view === 'broadcast' ? ' active' : ''}`}
          type="button"
          role="tab"
          aria-selected={view === 'broadcast'}
          onClick={() => onSelectView('broadcast')}
        >
          {t('tabs.broadcast')}
        </button>
      </nav>

      <div className="topbar-actions">
        <BroadcastStatus />

        <button
          className="icon-button topbar-settings"
          onClick={onOpenSettings}
          title={t('header.settings')}
          aria-label={t('header.settings')}
        >
          <Icon name="settings" size={18} />
        </button>
      </div>
    </header>
  )
}
