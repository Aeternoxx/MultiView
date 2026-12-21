import appLogo from '../../../../resources/icon.png'
import { useI18n } from '../i18n'
import type { BroadcastModel } from '../hooks/useBroadcast'
import { BroadcastControls } from './BroadcastControls'
import { Icon } from './Icon'

const views = ['library', 'live', 'spectator', 'broadcast'] as const
export type MainView = (typeof views)[number]

type TopBarProps = {
  onOpenSettings: () => void
  broadcast: BroadcastModel
  view: MainView
  onSelectView: (view: MainView) => void
}

export function TopBar({
  onOpenSettings,
  broadcast,
  view,
  onSelectView
}: TopBarProps): React.JSX.Element {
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
        {views.map((tab) => (
          <button
            key={tab}
            className={`view-tab${view === tab ? ' active' : ''}`}
            type="button"
            role="tab"
            aria-selected={view === tab}
            onClick={() => onSelectView(tab)}
          >
            {t(`tabs.${tab}`)}
          </button>
        ))}
      </nav>

      <div className="topbar-actions">
        <BroadcastControls broadcast={broadcast} header />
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
