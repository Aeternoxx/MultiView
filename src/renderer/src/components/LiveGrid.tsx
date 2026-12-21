import { useEffect, useRef, type PointerEvent, type RefObject } from 'react'
import type { AudioState, GridWindowStream, GridWindowTileSize, Stream } from '@shared/types'
import { MIN_TILE_HEIGHT, MIN_TILE_WIDTH } from '../lib/tiles'
import { DetachedCard } from './DetachedCard'
import { StreamCard } from './StreamCard'

type LiveGridProps = {
  gridRef: RefObject<HTMLDivElement | null>
  streams: GridWindowStream[]
  active: boolean
  soloId: string | null
  iceServers: RTCIceServer[]
  onStop: (id: string) => void
  onDetach: (stream: Stream) => void
  onReturn: (id: string) => void
  onAudioChange: (id: string, audio: AudioState) => void
  onSolo: (id: string) => void
  onAspectRatio: (id: string, ratio: number) => void
  onResize: (id: string, size: GridWindowTileSize) => void
  onReorder: (id: string, targetId: string) => void
}

export function LiveGrid({
  gridRef,
  streams,
  active,
  soloId,
  iceServers,
  onStop,
  onDetach,
  onReturn,
  onAudioChange,
  onSolo,
  onAspectRatio,
  onResize,
  onReorder
}: LiveGridProps): React.JSX.Element {
  const dragged = useRef<string | null>(null)
  const stopResize = useRef<(() => void) | null>(null)
  useEffect(() => () => stopResize.current?.(), [])

  const startResize = (event: PointerEvent<HTMLButtonElement>, stream: GridWindowStream): void => {
    event.preventDefault()
    event.stopPropagation()
    stopResize.current?.()
    const card = event.currentTarget.closest('.stream-card')
    const grid = gridRef.current
    if (!card || !grid) return
    const startX = event.clientX
    const rect = card.getBoundingClientRect()
    const ratio = stream.aspectRatio || rect.width / Math.max(1, rect.height)
    const maxWidth = Math.max(MIN_TILE_WIDTH, grid.getBoundingClientRect().width)
    let frame = 0
    let pendingWidth = rect.width
    const apply = (): void => {
      frame = 0
      const width = Math.max(MIN_TILE_WIDTH, Math.min(maxWidth, pendingWidth))
      onResize(stream.id, { width, height: Math.max(MIN_TILE_HEIGHT, width / ratio) })
    }
    const onMove = (move: globalThis.PointerEvent): void => {
      pendingWidth = rect.width + move.clientX - startX
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const stop = (): void => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', stop)
      stopResize.current = null
    }
    const onUp = (): void => {
      if (frame) {
        cancelAnimationFrame(frame)
        apply()
      }
      stop()
    }
    stopResize.current = stop
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
    window.addEventListener('pointercancel', stop, { once: true })
  }

  return (
    <div className="stream-grid" ref={gridRef}>
      {streams.map((stream) => (
        <div
          key={stream.id}
          className="sortable-stream"
          style={
            stream.size
              ? {
                  width: stream.size.width,
                  maxWidth: 'none',
                  flex: `0 0 ${stream.size.width}px`,
                  height: stream.size.height
                }
              : undefined
          }
          draggable
          onDragStart={(event) => {
            const target = event.target as HTMLElement | null
            if (
              !target?.closest('.live-name') &&
              target?.closest(
                'button, input, video, .view-controls, .audio-controls, .video-container'
              )
            ) {
              event.preventDefault()
              return
            }
            dragged.current = stream.id
          }}
          onDragEnd={() => {
            dragged.current = null
          }}
          onDragOver={(event) => event.preventDefault()}
          onDrop={() => {
            if (dragged.current && dragged.current !== stream.id)
              onReorder(dragged.current, stream.id)
            dragged.current = null
          }}
        >
          {stream.detached ? (
            <DetachedCard stream={stream} onReturn={onReturn} />
          ) : (
            <StreamCard
              stream={stream}
              active={active}
              audio={stream.audio}
              solo={soloId === stream.id}
              size={stream.size}
              aspectRatio={stream.aspectRatio}
              iceServers={iceServers}
              onStop={onStop}
              onUnavailable={onStop}
              onDetach={onDetach}
              onAudioChange={onAudioChange}
              onSolo={onSolo}
              onAspectRatio={onAspectRatio}
              onResizeStart={(event) => startResize(event, stream)}
            />
          )}
        </div>
      ))}
    </div>
  )
}
