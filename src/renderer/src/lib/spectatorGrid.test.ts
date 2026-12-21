import { describe, expect, it } from 'vitest'
import { fitSpectatorGrid } from './spectatorGrid'

describe('spectator grid', () => {
  it('maximizes a single stream while preserving its aspect ratio', () => {
    expect(fitSpectatorGrid(900, 500, [16 / 9])).toMatchObject({
      columns: 1,
      rows: 1,
      tiles: [{ left: 6, top: 0, width: 888, height: 500 }]
    })
  })

  it('changes the column count when the viewport becomes taller or wider', () => {
    const ratios = Array.from({ length: 4 }, () => 16 / 9)
    expect(fitSpectatorGrid(1600, 360, ratios)?.columns).toBe(4)
    expect(fitSpectatorGrid(400, 900, ratios)?.columns).toBe(1)
  })

  it.each([1, 2, 3, 5, 9, 20, 50])('fits all %i streams inside a small viewport', (count) => {
    const width = 430
    const height = 260
    const ratios = Array.from({ length: count }, (_, index) => (index % 2 ? 16 / 9 : 9 / 16))
    const layout = fitSpectatorGrid(width, height, ratios)
    expect(layout).not.toBeNull()
    if (!layout) return
    expect(layout.columns * layout.rows).toBeGreaterThanOrEqual(count)
    expect(layout.tiles).toHaveLength(count)
    for (const tile of layout.tiles) {
      expect(tile.left).toBeGreaterThanOrEqual(0)
      expect(tile.top).toBeGreaterThanOrEqual(0)
      expect(tile.left + tile.width).toBeLessThanOrEqual(width)
      expect(tile.top + tile.height).toBeLessThanOrEqual(height)
    }
    for (const [index, a] of layout.tiles.entries()) {
      for (const b of layout.tiles.slice(index + 1)) {
        expect(
          a.left + a.width <= b.left ||
            b.left + b.width <= a.left ||
            a.top + a.height <= b.top ||
            b.top + b.height <= a.top
        ).toBe(true)
      }
    }
  })

  it('uses the extra width of a less populated row', () => {
    const layout = fitSpectatorGrid(
      960,
      520,
      Array.from({ length: 5 }, () => 16 / 9)
    )
    expect(layout?.rows).toBe(2)
    expect(layout?.tiles[3].width).toBeGreaterThan(layout?.tiles[0].width ?? 0)
  })

  it('waits for a visible viewport and accepts unknown video ratios', () => {
    expect(fitSpectatorGrid(0, 500, [16 / 9])).toBeNull()
    expect(fitSpectatorGrid(800, 500, [])).toBeNull()
    expect(fitSpectatorGrid(800, 500, [0, NaN, 16 / 9])).not.toBeNull()
  })
})
