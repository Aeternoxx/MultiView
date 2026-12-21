import type { Stream } from '@shared/types'
import { useStreamAvailability } from '../hooks/useStreamAvailability'
import { useI18n } from '../i18n'

type StreamChoiceProps = {
  stream: Stream
  checked: boolean
  probing: boolean
  iceServers: RTCIceServer[]
  refreshTick: number
  onChange: (id: string, selected: boolean) => void
}

export function StreamChoice({
  stream,
  checked,
  probing,
  iceServers,
  refreshTick,
  onChange
}: StreamChoiceProps): React.JSX.Element {
  const { t } = useI18n()
  const availability = useStreamAvailability({
    url: stream.url,
    enabled: probing && !checked,
    iceServers,
    refreshTick
  })
  const online = availability === 'online'
  const status = t(`availability.${availability}`)

  return (
    <label
      className={`stream-choice${checked ? ' selected' : ''}${!online ? ' unavailable' : ''}`}
      title={`${stream.name} · ${status}`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={!checked && !online}
        aria-label={t('library.selectFor', { name: stream.name })}
        onChange={(event) => onChange(stream.id, event.target.checked)}
      />
      <span className={`availability-dot ${availability}`} aria-hidden="true" />
      <span className="stream-choice-text">
        <strong>{stream.name}</strong>
        <small>{status}</small>
      </span>
    </label>
  )
}
