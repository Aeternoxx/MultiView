export type SpectatorGridLayout = {
  columns: number
  rows: number
  gap: number
  tiles: { left: number; top: number; width: number; height: number }[]
}

const DEFAULT_RATIO = 16 / 9
const DEFAULT_GAP = 10

/** Fit balanced rows of aspect-ratio-preserving tiles and maximize visible video area. */
export function fitSpectatorGrid(
  width: number,
  height: number,
  aspectRatios: readonly number[]
): SpectatorGridLayout | null {
  const count = aspectRatios.length
  if (!count || !Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1)
    return null

  const ratios = aspectRatios.map((ratio) =>
    Number.isFinite(ratio) && ratio > 0 ? ratio : DEFAULT_RATIO
  )
  const gap = Math.min(
    DEFAULT_GAP,
    Math.floor(Math.min(width, height) / Math.ceil(Math.sqrt(count)) / 4)
  )
  let best: SpectatorGridLayout | null = null
  let bestArea = -1

  for (let rows = 1; rows <= count; rows++) {
    const availableHeight = height - gap * (rows - 1)
    if (availableHeight < rows) continue

    // Distribute the remainder evenly to avoid an unnecessarily sparse last row.
    const perRow = Math.floor(count / rows)
    const extra = count % rows
    const groups: { ratios: number[]; maxHeight: number }[] = []
    let offset = 0
    for (let row = 0; row < rows; row++) {
      const length = perRow + (row < extra ? 1 : 0)
      const items = ratios.slice(offset, offset + length)
      const ratioSum = items.reduce((sum, ratio) => sum + ratio, 0)
      groups.push({
        ratios: items,
        maxHeight: (width - gap * (length - 1)) / ratioSum
      })
      offset += length
    }

    const totalHeight = groups.reduce((sum, group) => sum + group.maxHeight, 0)
    if (totalHeight <= 0 || groups.some((group) => group.maxHeight <= 0)) continue

    const scale = Math.min(1, availableHeight / totalHeight)
    const sizes = groups.map((group) => {
      const rowHeight = Math.floor(group.maxHeight * scale)
      const widths = group.ratios.map((ratio) => Math.floor(rowHeight * ratio))
      return {
        height: rowHeight,
        widths,
        totalWidth: widths.reduce((sum, item) => sum + item, 0) + gap * (widths.length - 1)
      }
    })
    if (
      sizes.some(
        (row) => row.height < 1 || row.widths.some((item) => item < 1) || row.totalWidth > width
      )
    )
      continue

    const area = sizes.reduce(
      (sum, row) => sum + row.height * row.widths.reduce((rowSum, item) => rowSum + item, 0),
      0
    )
    if (area <= bestArea) continue

    const tiles: SpectatorGridLayout['tiles'] = []
    const usedHeight = sizes.reduce((sum, row) => sum + row.height, 0) + gap * (rows - 1)
    let top = Math.floor((height - usedHeight) / 2)
    for (const row of sizes) {
      let left = Math.floor((width - row.totalWidth) / 2)
      for (const tileWidth of row.widths) {
        tiles.push({ left, top, width: tileWidth, height: row.height })
        left += tileWidth + gap
      }
      top += row.height + gap
    }
    bestArea = area
    best = { columns: Math.ceil(count / rows), rows, gap, tiles }
  }

  return best
}
