/**
 * Tile geometry shared by the grid CSS, the resize grip and the storage
 * validation. A tile has a fixed default width so enlarging the main window
 * reflows the grid instead of zooming the videos, and a manual resize is frozen
 * until the user drags the grip again.
 */
export const DEFAULT_TILE_WIDTH = 440
export const MIN_TILE_WIDTH = 280
export const MIN_TILE_HEIGHT = 200

import type { GridWindowStream, GridWindowTileSize } from '@shared/types'

export function fitLiveTiles(
  grid: HTMLElement,
  streams: GridWindowStream[],
  columns?: number
): GridWindowTileSize | null {
  if (!streams.length) return null
  const rect = grid.getBoundingClientRect()
  if (rect.width <= 0) return null
  const style = window.getComputedStyle(grid)
  const columnGap = parseFloat(style.columnGap) || 18
  const rowGap = parseFloat(style.rowGap) || columnGap
  const workspace = grid.closest('.workspace, .live-popup-workspace')
  const bottom = workspace?.getBoundingClientRect().bottom ?? window.innerHeight
  const padding = workspace ? parseFloat(window.getComputedStyle(workspace).paddingBottom) || 0 : 0
  const availableHeight = Math.max(MIN_TILE_HEIGHT, bottom - rect.top - padding - 6)
  const avgRatio = streams.reduce((sum, stream) => sum + stream.aspectRatio, 0) / streams.length
  let best: { width: number; area: number } | null = null
  const from = columns ?? 1
  const to = columns ?? streams.length
  for (let cols = from; cols <= to; cols++) {
    const rows = Math.ceil(streams.length / cols)
    const cellWidth = (rect.width - (cols - 1) * columnGap) / cols
    const cellHeight = (availableHeight - (rows - 1) * rowGap) / rows
    if (cellWidth < MIN_TILE_WIDTH || cellHeight < MIN_TILE_HEIGHT) continue
    const width = Math.min(cellWidth, cellHeight * avgRatio)
    const area = (width * width) / avgRatio
    if (!best || area > best.area) best = { width, area }
  }
  const width = Math.max(
    MIN_TILE_WIDTH,
    Math.floor(
      best?.width ?? Math.min(Math.max(rect.width, MIN_TILE_WIDTH), availableHeight * avgRatio)
    )
  )
  return { width, height: Math.max(MIN_TILE_HEIGHT, Math.floor(width / avgRatio)) }
}
