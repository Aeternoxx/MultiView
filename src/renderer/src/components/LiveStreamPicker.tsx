import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Stream } from '@shared/types'
import { useI18n } from '../i18n'
import { getAvailability, subscribeAvailability } from '../lib/availability'
import { invalidateProbeCache } from '../lib/probe'
import { Icon } from './Icon'
import { StreamChoice } from './StreamChoice'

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
  const panelRef = useRef<HTMLElement>(null)
  const expanded = visible && open
  const availableCount = useSyncExternalStore(
    subscribeAvailability,
    () =>
      streams.filter(
        (stream) => !selectedIds.includes(stream.id) && getAvailability(stream.url) === 'online'
      ).length,
    () => 0
  )

  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!expanded || !panel) return

    const workspace = panel.closest('.workspace')
    const fitPanel = (): void => {
      const bottom = Math.min(
        window.innerHeight,
        workspace?.getBoundingClientRect().bottom ?? window.innerHeight
      )
      const available = Math.max(0, Math.floor(bottom - panel.getBoundingClientRect().top - 8))
      panel.style.maxHeight = `${Math.min(370, available)}px`
    }
    const closeOnScroll = (): void => setOpen(false)
    fitPanel()
    const observer = new ResizeObserver(fitPanel)
    if (workspace) {
      observer.observe(workspace)
      workspace.addEventListener('scroll', closeOnScroll)
    }
    window.addEventListener('resize', fitPanel)
    return () => {
      observer.disconnect()
      workspace?.removeEventListener('scroll', closeOnScroll)
      window.removeEventListener('resize', fitPanel)
    }
  }, [expanded])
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
        {t('live.streams')}
        <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
      </button>
      {expanded && (
        <aside
          id="live-stream-picker"
          ref={panelRef}
          className="stream-picker live-picker"
          aria-label={t('live.streams')}
        >
          <div className="stream-picker-heading">
            <h3>{t('live.streams')}</h3>
            <div className="stream-picker-actions">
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
          <div className="stream-picker-list">
            {streams.map((stream) => (
              <StreamChoice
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
