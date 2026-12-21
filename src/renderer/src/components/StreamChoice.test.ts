import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Availability } from '../lib/availability'
import { useStreamAvailability } from '../hooks/useStreamAvailability'
import { StreamChoice } from './StreamChoice'

vi.mock('../hooks/useStreamAvailability', () => ({ useStreamAvailability: vi.fn() }))
vi.mock('../i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

function renderChoice(availability: Availability, checked = false): string {
  vi.mocked(useStreamAvailability).mockReturnValue(availability)
  return renderToStaticMarkup(
    createElement(StreamChoice, {
      stream: { id: 'camera', name: 'Camera', url: 'https://example.com/camera/whep' },
      checked,
      probing: true,
      iceServers: [],
      refreshTick: 0,
      onChange: vi.fn()
    })
  )
}

describe('stream selection', () => {
  it.each(['checking', 'offline'] as const)(
    'greys out and disables an unselected %s stream',
    (availability) => {
      const markup = renderChoice(availability)
      expect(markup).toContain('stream-choice unavailable')
      expect(markup).toContain('disabled=""')
    }
  )

  it('allows selecting an available stream', () => {
    expect(renderChoice('online')).not.toContain('disabled=""')
    expect(vi.mocked(useStreamAvailability)).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true })
    )
  })

  it('allows deselecting a selected stream even while it is reconnecting', () => {
    const markup = renderChoice('checking', true)
    expect(markup).toContain('checked=""')
    expect(markup).not.toContain('disabled=""')
    expect(vi.mocked(useStreamAvailability)).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false })
    )
  })
})
