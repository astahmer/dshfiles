import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SEASONAL_DEFAULTS } from '../src/activation.js'
import type { SeasonalState, Source } from '../src/controller.js'
import { CountdownStatusItem } from '../src/countdown.js'

const controllerOf = (state: SeasonalState): Source<SeasonalState> => ({ getSnapshot: () => state, subscribe: () => () => undefined })
const active: SeasonalState = { active: true, settings: SEASONAL_DEFAULTS }

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('CountdownStatusItem', () => {
  it('says how many days are left while the theme is active', () => {
    render(<CountdownStatusItem controller={controllerOf(active)} now={() => new Date(2026, 10, 29, 18, 0)} />)
    expect(screen.getByTestId('status-item-seasonal-countdown').textContent).toContain('26 days to Christmas')
  })

  it('hides after December 25', () => {
    const { container } = render(<CountdownStatusItem controller={controllerOf(active)} now={() => new Date(2026, 11, 26, 9, 0)} />)
    expect(container.innerHTML).toBe('')
  })

  it('hides outside the month before Christmas and arms no timer then', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 10, 12, 0))
    const setTimeout = vi.spyOn(globalThis, 'setTimeout')
    const january = render(<CountdownStatusItem controller={controllerOf(active)} now={() => new Date()} />)
    expect(january.container.innerHTML).toBe('')
    vi.setSystemTime(new Date(2026, 11, 27, 12, 0))
    const afterChristmas = render(<CountdownStatusItem controller={controllerOf(active)} now={() => new Date()} />)
    expect(afterChristmas.container.innerHTML).toBe('')
    expect(setTimeout).not.toHaveBeenCalled()
  })

  it('reads the new day when the tab comes back after sleeping across midnight', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 20, 22, 0))
    render(<CountdownStatusItem controller={controllerOf(active)} now={() => new Date()} />)
    expect(screen.getByTestId('status-item-seasonal-countdown').textContent).toContain('5 days to Christmas')
    // A sleeping machine fires no timer: the clock jumps without the midnight timeout running.
    vi.setSystemTime(new Date(2026, 11, 22, 8, 0))
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(screen.getByTestId('status-item-seasonal-countdown').textContent).toContain('3 days to Christmas')
  })

  it('hides while the theme is inactive or the countdown is off', () => {
    const now = () => new Date(2026, 11, 1)
    const inactive = render(<CountdownStatusItem controller={controllerOf({ ...active, active: false })} now={now} />)
    expect(inactive.container.innerHTML).toBe('')
    const off = render(<CountdownStatusItem controller={controllerOf({ ...active, settings: { ...SEASONAL_DEFAULTS, countdown: false } })} now={now} />)
    expect(off.container.innerHTML).toBe('')
  })

  it('arms one timer to the next midnight and moves on to the next day there', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 24, 23, 0))
    const setTimeout = vi.spyOn(globalThis, 'setTimeout')
    render(<CountdownStatusItem controller={controllerOf(active)} now={() => new Date()} />)
    expect(screen.getByTestId('status-item-seasonal-countdown').textContent).toContain('1 day to Christmas')
    expect(setTimeout).toHaveBeenCalledTimes(1)
    expect(setTimeout.mock.calls[0]?.[1]).toBe(3_600_000)
    act(() => {
      vi.advanceTimersByTime(3_600_000)
    })
    expect(screen.getByTestId('status-item-seasonal-countdown').textContent).toContain('Merry Christmas')
    expect(vi.getTimerCount()).toBe(1)
  })
})
