import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { AudioState, Stream } from '@shared/types'
import { useStreamAvailability } from '../hooks/useStreamAvailability'
import { useI18n } from '../i18n'
import { getAvailability, subscribeAvailability } from '../lib/availability'
import { clearProbeCache } from '../lib/probe'
import { fitSpectatorGrid } from '../lib/spectatorGrid'
import { Icon } from './Icon'
import { StreamCard } from './StreamCard'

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
  onOpenLibrary
}: SpectatorPageProps): React.JSX.Element {
  const { t } = useI18n()
  const gridRef = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const [refreshTick, setRefreshTick] = useState(0)
  const selected = streams.filter((stream) => selectedIds.includes(stream.id))
  const unmuted = selected.filter((stream) => !getAudio(stream.id).muted)
  const availableCount = useSyncExternalStore(
    subscribeAvailability,
    () =>
      streams.filter(
        (stream) => !selectedIds.includes(stream.id) && getAvailability(stream.url) === 'online'
      ).length,
    () => 0
  )

  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!visible || !grid) return

    const measure = (): void => {
      const width = grid.clientWidth
      const height = grid.clientHeight
      if (width > 0 && height > 0) {
        setBounds((current) =>
          current.width === width && current.height === height ? current : { width, height }
        )
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(grid)
    return () => observer.disconnect()
  }, [visible])

  const layout = fitSpectatorGrid(
    bounds.width,
    bounds.height,
    selected.map((stream) => aspectRatios[stream.id] ?? 16 / 9)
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
        <div className="spectator-grid" ref={gridRef}>
          {selected.length === 0 ? (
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
          ) : visible && layout ? (
            selected.map((stream, index) => (
              <div key={stream.id} className="spectator-tile" style={layout.tiles[index]}>
                <StreamCard
                  stream={stream}
                  audio={getAudio(stream.id)}
                  solo={unmuted.length === 1 && unmuted[0].id === stream.id}
                  layout="spectator"
                  iceServers={iceServers}
                  onStop={stop}
                  onUnavailable={stop}
                  onAudioChange={onAudioChange}
                  onSolo={onSolo}
                  onAspectRatio={onAspectRatio}
                />
              </div>
            ))
          ) : null}
        </div>
      </div>
    </section>
  )
}
