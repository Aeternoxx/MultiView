import type { BroadcastState } from '@shared/types'
import type { BroadcastModel } from '../hooks/useBroadcast'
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

export function BroadcastControls({
  broadcast,
  header = false
}: {
  broadcast: BroadcastModel
  header?: boolean
}): React.JSX.Element | null {
  const { t } = useI18n()
  const { state, active, busy, canStart, pathsChanged, localError, run } = broadcast
  if (state?.supported === false) return null

  const phase = !active && localError ? 'error' : state?.phase
  const label =
    busy || !phase
      ? 'broadcast.busy'
      : header && phase === 'unconfigured'
        ? 'broadcast.status.unconfiguredShort'
        : state?.engine === 'gsr' && phase === 'unconfigured'
          ? 'broadcast.gsrUnconfigured'
          : phaseLabels[phase]

  return (
    <div className={header ? 'broadcast-controls broadcast-controls-header' : 'broadcast-controls'}>
      <button
        type="button"
        className={active ? 'secondary-button danger' : 'primary-button'}
        disabled={
          !state?.supported ||
          busy ||
          state.phase === 'stopping' ||
          (!active && (!canStart || pathsChanged))
        }
        onClick={() => void run({ type: active ? 'stop' : 'start' })}
      >
        <Icon name={active ? 'stop' : 'play'} size={15} />
        {t(active ? 'broadcast.stop' : 'broadcast.start')}
      </button>
      <p className="broadcast-status" role="status" title={localError || state?.error || t(label)}>
        {header ? (
          <span
            className={`on-air${phase === 'live' ? ' is-live' : active ? ' is-pending' : ''}`}
            aria-hidden="true"
          >
            ON AIR
          </span>
        ) : (
          <span
            className={`availability-dot ${phase === 'live' ? 'online' : active || busy || !phase ? 'checking' : 'offline'}`}
          />
        )}
        <span>{t(label)}</span>
      </p>
    </div>
  )
}
