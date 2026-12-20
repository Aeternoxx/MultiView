import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Availability } from '../lib/availability'
import { useStreamAvailability } from '../hooks/useStreamAvailability'
import { LibraryRow } from './LibraryRow'

vi.mock('../hooks/useStreamAvailability', () => ({
  useStreamAvailability: vi.fn()
}))

vi.mock('../i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

function renderRow(
  availability: Availability,
  active: { running?: boolean; detached?: boolean } = {}
): string {
  vi.mocked(useStreamAvailability).mockReturnValue(availability)
  return renderToStaticMarkup(
    createElement(LibraryRow, {
      stream: { id: 'camera', name: 'Camera', url: 'https://example.com/camera/whep' },
      probing: true,
      running: active.running ?? false,
      detached: active.detached ?? false,
      selected: false,
      iceServers: [],
      refreshTick: 0,
      onSelect: vi.fn(),
      onToggle: vi.fn(),
      onDetach: vi.fn(),
      onEdit: vi.fn(),
      onRemove: vi.fn(),
      onDragStart: vi.fn(),
      onDragEnd: vi.fn(),
      onDrop: vi.fn()
    })
  )
}

function isDisabled(markup: string, label: string): boolean {
  const control = markup
    .match(/<(?:button|input)\b[^>]*>/g)
    ?.find((tag) => tag.includes(`aria-label="${label}"`))
  expect(control).toBeDefined()
  return control?.includes('disabled=""') ?? false
}

describe('stream launch controls', () => {
  it.each(['checking', 'offline'] as const)(
    'blocks every new launch while availability is %s',
    (availability) => {
      const markup = renderRow(availability)
      expect(isDisabled(markup, 'stream.start')).toBe(true)
      expect(isDisabled(markup, 'stream.detach')).toBe(true)
      expect(isDisabled(markup, 'library.selectFor')).toBe(true)
    }
  )

  it('unlocks playback and selection only when the stream is online', () => {
    const markup = renderRow('online')
    expect(isDisabled(markup, 'stream.start')).toBe(false)
    expect(isDisabled(markup, 'stream.detach')).toBe(false)
    expect(isDisabled(markup, 'library.selectFor')).toBe(false)
  })

  it('keeps stopping and transferring an active Live tile available', () => {
    const markup = renderRow('checking', { running: true })
    expect(isDisabled(markup, 'stream.stop')).toBe(false)
    expect(isDisabled(markup, 'stream.detach')).toBe(false)
    expect(isDisabled(markup, 'library.selectFor')).toBe(true)
  })

  it('keeps stopping a detached stream available without opening a second miniature', () => {
    const markup = renderRow('checking', { detached: true })
    expect(isDisabled(markup, 'stream.stop')).toBe(false)
    expect(isDisabled(markup, 'stream.detach')).toBe(true)
  })
})
