import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AudioState, Stream } from '@shared/types'
import { fitSpectatorGrid } from '../lib/spectatorGrid'
import { StreamCard } from './StreamCard'

type SpectatorGridProps = {
  visible: boolean
  streams: Stream[]
  aspectRatios: Record<string, number>
  iceServers: RTCIceServer[]
  getAudio: (id: string) => AudioState
  onAudioChange: (id: string, audio: AudioState) => void
  onSolo: (id: string) => void
  onAspectRatio: (id: string, ratio: number) => void
  onStop: (id: string) => void
  empty: ReactNode
}

export function SpectatorGrid({
  visible,
  streams,
  aspectRatios,
  iceServers,
  getAudio,
  onAudioChange,
  onSolo,
  onAspectRatio,
  onStop,
  empty
}: SpectatorGridProps): React.JSX.Element {
  const gridRef = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })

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
    streams.map((stream) => aspectRatios[stream.id] ?? 16 / 9)
  )
  const unmuted = streams.filter((stream) => !getAudio(stream.id).muted)

  return (
    <div className="spectator-grid" ref={gridRef}>
      {streams.length === 0
        ? empty
        : visible && layout
          ? streams.map((stream, index) => (
              <div key={stream.id} className="spectator-tile" style={layout.tiles[index]}>
                <StreamCard
                  stream={stream}
                  audio={getAudio(stream.id)}
                  solo={unmuted.length === 1 && unmuted[0].id === stream.id}
                  layout="spectator"
                  iceServers={iceServers}
                  onStop={onStop}
                  onUnavailable={onStop}
                  onAudioChange={onAudioChange}
                  onSolo={onSolo}
                  onAspectRatio={onAspectRatio}
                />
              </div>
            ))
          : null}
    </div>
  )
}
