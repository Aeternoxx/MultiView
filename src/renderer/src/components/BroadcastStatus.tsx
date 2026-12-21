import { useEffect, useState } from 'react'
import type { BroadcastState } from '@shared/types'
import { useI18n, type TranslationKey } from '../i18n'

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

/**
 * Live broadcast phase in the top bar, next to the add-stream and settings
 * buttons, so the state is visible from anywhere in the app.
 */
export function BroadcastStatus(): React.JSX.Element {
  const { t } = useI18n()
  const [state, setState] = useState<BroadcastState | null>(null)

  useEffect(() => {
    const unsubscribe = window.api.onBroadcastState(setState)
    void window.api
      .getBroadcastState()
      .then(setState)
      .catch(() => undefined)
    return unsubscribe
  }, [])

  if (!state?.supported) return <></>
  const active = ['connecting', 'waiting-capture', 'live', 'reconnecting', 'stopping'].includes(
    state.phase
  )
  // Retro studio "ON AIR" lamp: red while broadcasting, grey otherwise. The
  // phase label stays as the tooltip for anyone who hovers it.
  return (
    <span
      className={`on-air${active ? ' is-live' : ''}`}
      role="status"
      title={t(phaseLabels[state.phase])}
    >
      ON AIR
    </span>
  )
}