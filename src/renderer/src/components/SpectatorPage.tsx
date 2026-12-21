import { useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react'
import type { AudioState, Stream } from '@shared/types'
import { useStreamAvailability } from '../hooks/useStreamAvailability'
import { useI18n } from '../i18n'
import { getAvailability, subscribeAvailability } from '../lib/availability'
import { clearProbeCache } from '../lib/probe'
import { Icon } from './Icon'
import { SpectatorGrid } from './SpectatorGrid'

type SpectatorChoiceProps = {
  stream: Stream
  checked: boolean
  probing: boolean
  iceServers: RTCIceServer[]
  refreshTick: number
  onChange: (id: string, selected: boolean) => void
}

export function SpectatorChoice({
  stream,
  checked,
  probing,
  iceServers,
  refreshTick,
  onChange
}: SpectatorChoiceProps): React.JSX.Element {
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
      className={`spectator-choice${checked ? ' selected' : ''}${!online ? ' unavailable' : ''}`}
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
      <span className="spectator-choice-text">
        <strong>{stream.name}</strong>
        <small>{status}</small>
      </span>
    </label>
  )
}

type SpectatorPageProps = {
  visible: boolean
  streams: Stream[]
  selectedIds: string[]
  setSelectedIds: Dispatch<SetStateAction<string[]>>
  aspectRatios: Record<string, number>
  iceServers: RTCIceServer[]
  getAudio: (id: string) => AudioState
  onAudioChange: (id: string, audio: AudioState) => void
  onSolo: (id: string) => void
  onAspectRatio: (id: string, aspectRatio: number) => void
  onOpenLibrary: () => void
  floating: boolean
  onFloat: () => void
  onReturn: () => void
}

export function SpectatorPage({
  visible,
  streams,
  selectedIds,
  setSelectedIds,
  aspectRatios,
  iceServers,
  getAudio,
  onAudioChange,
  onSolo,
  onAspectRatio,
  onOpenLibrary,
  floating,
  onFloat,
  onReturn
}: SpectatorPageProps): React.JSX.Element {
  const { t } = useI18n()
  const [refreshTick, setRefreshTick] = useState(0)
  const selected = streams.filter((stream) => selectedIds.includes(stream.id))
  const availableCount = useSyncExternalStore(
    subscribeAvailability,
    () =>
      streams.filter(
        (stream) => !selectedIds.includes(stream.id) && getAvailability(stream.url) === 'online'
      ).length,
    () => 0
  )

  const changeSelection = (id: string, checked: boolean): void => {
    if (checked) {
      const stream = streams.find((item) => item.id === id)
      if (!stream || getAvailability(stream.url) !== 'online') return
    }
    setSelectedIds((current) =>
      checked ? [...new Set([...current, id])] : current.filter((item) => item !== id)
    )
  }

  const clearSelection = (): void => setSelectedIds([])

  const selectAvailable = (): void => {
    setSelectedIds((current) => [
      ...new Set([
        ...current,
        ...streams
          .filter((stream) => getAvailability(stream.url) === 'online')
          .map((stream) => stream.id)
      ])
    ])
  }

  const stop = (id: string): void => changeSelection(id, false)

  const refresh = (): void => {
    clearProbeCache()
    setRefreshTick((current) => current + 1)
  }

  return (
    <section className="workspace spectator-workspace" hidden={!visible}>
      <div className="section-heading spectator-heading">
        <div>
          <h2>{t('tabs.spectator')}</h2>
          <p>{t('spectator.count', { count: selected.length })}</p>
        </div>
        <div className="spectator-heading-actions">
          <button
            className="secondary-button"
            type="button"
            onClick={floating ? onReturn : onFloat}
            disabled={!floating && selected.length === 0}
          >
            <Icon name={floating ? 'back' : 'detach'} size={14} />
            {t(floating ? 'stream.detached.return' : 'spectator.float')}
          </button>
          <button
            className="secondary-button"
            type="button"
            onClick={refresh}
            disabled={streams.length === 0}
            title={t('library.refreshHint')}
          >
            <Icon name="refresh" size={14} />
            {t('library.refresh')}
          </button>
        </div>
      </div>
      <div className="spectator-layout">
        <aside className="spectator-picker" aria-label={t('spectator.streams')}>
          <div className="spectator-picker-heading">
            <h3>{t('spectator.streams')}</h3>
            <div className="spectator-picker-actions">
              <button
                className="icon-button"
                type="button"
                onClick={selectAvailable}
                disabled={availableCount === 0}
                title={t('library.selectAllHint')}
                aria-label={t('library.selectAllHint')}
              >
                <Icon name="check" size={14} />
              </button>
              <button
                className="icon-button"
                type="button"
                onClick={clearSelection}
                disabled={selected.length === 0}
                title={t('library.clearSelectionHint')}
                aria-label={t('library.clearSelectionHint')}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          </div>
          <div className="spectator-list">
            {streams.map((stream) => (
              <SpectatorChoice
                key={stream.id}
                stream={stream}
                checked={selectedIds.includes(stream.id)}
                probing={visible}
                iceServers={iceServers}
                refreshTick={refreshTick}
                onChange={changeSelection}
              />
            ))}
          </div>
        </aside>
        {floating ? (
          <div className="spectator-empty">
            <Icon name="detach" size={32} />
            <h3>{t('spectator.floating')}</h3>
            <button type="button" className="secondary-button" onClick={onReturn}>
              {t('stream.detached.return')}
            </button>
          </div>
        ) : (
          <SpectatorGrid
            visible={visible}
            streams={selected}
            aspectRatios={aspectRatios}
            iceServers={iceServers}
            getAudio={getAudio}
            onAudioChange={onAudioChange}
            onSolo={onSolo}
            onAspectRatio={onAspectRatio}
            onStop={stop}
            empty={
              <div className="spectator-empty">
                <Icon name="grid" size={32} />
                <h3>{t('spectator.empty')}</h3>
                <p>{t(streams.length === 0 ? 'spectator.noStreams' : 'spectator.choose')}</p>
                {streams.length === 0 && (
                  <button className="primary-button" onClick={onOpenLibrary}>
                    {t('live.empty.action')}
                  </button>
                )}
              </div>
            }
          />
        )}
      </div>
    </section>
  )
}
