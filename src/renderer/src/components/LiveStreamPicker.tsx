import { useState, useSyncExternalStore } from 'react'
import type { Stream } from '@shared/types'
import { useI18n } from '../i18n'
import { getAvailability, subscribeAvailability } from '../lib/availability'
import { invalidateProbeCache } from '../lib/probe'
import { Icon } from './Icon'
import { SpectatorChoice } from './SpectatorPage'

type Props = {
  visible: boolean
  streams: Stream[]
  selectedIds: string[]
  iceServers: RTCIceServer[]
  onChange: (id: string, checked: boolean) => void
}

export function LiveStreamPicker({
  visible,
  streams,
  selectedIds,
  iceServers,
  onChange
}: Props): React.JSX.Element {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const expanded = visible && open
  const availableCount = useSyncExternalStore(
    subscribeAvailability,
    () =>
      streams.filter(
        (stream) => !selectedIds.includes(stream.id) && getAvailability(stream.url) === 'online'
      ).length,
    () => 0
  )
  return (
    <div
      className="live-picker-anchor"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setOpen(false)
      }}
    >
      <button
        type="button"
        className={`secondary-button${expanded ? ' active' : ''}`}
        onClick={() => setOpen(!open)}
        aria-expanded={expanded}
        aria-controls="live-stream-picker"
      >
        <Icon name="grid" size={14} />
        {t('spectator.streams')}
        <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
      </button>
      {expanded && (
        <aside
          id="live-stream-picker"
          className="spectator-picker live-picker"
          aria-label={t('spectator.streams')}
        >
          <div className="spectator-picker-heading">
            <h3>{t('spectator.streams')}</h3>
            <div className="spectator-picker-actions">
              <button
                type="button"
                className="icon-button"
                disabled={!availableCount}
                title={t('library.selectAllHint')}
                aria-label={t('library.selectAllHint')}
                onClick={() =>
                  streams
                    .filter(
                      (stream) =>
                        !selectedIds.includes(stream.id) && getAvailability(stream.url) === 'online'
                    )
                    .forEach((stream) => onChange(stream.id, true))
                }
              >
                <Icon name="check" size={14} />
              </button>
              <button
                type="button"
                className="icon-button"
                disabled={!selectedIds.length}
                title={t('library.clearSelectionHint')}
                aria-label={t('library.clearSelectionHint')}
                onClick={() => selectedIds.forEach((id) => onChange(id, false))}
              >
                <Icon name="close" size={14} />
              </button>
              <button
                type="button"
                className="icon-button"
                disabled={!streams.length}
                title={t('library.refreshHint')}
                aria-label={t('library.refreshHint')}
                onClick={() => {
                  streams
                    .filter((stream) => !selectedIds.includes(stream.id))
                    .forEach((stream) => invalidateProbeCache(stream.url))
                  setRefreshTick((current) => current + 1)
                }}
              >
                <Icon name="refresh" size={14} />
              </button>
            </div>
          </div>
          <div className="spectator-list">
            {streams.map((stream) => (
              <SpectatorChoice
                key={stream.id}
                stream={stream}
                checked={selectedIds.includes(stream.id)}
                probing={expanded}
                iceServers={iceServers}
                refreshTick={refreshTick}
                onChange={onChange}
              />
            ))}
          </div>
        </aside>
      )}
    </div>
  )
}
