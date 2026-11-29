// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThreadSelectionBar } from './thread-selection-bar.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The tooltip's popper measures its trigger; jsdom has no ResizeObserver. */
class SilentResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const mount = (overrides: Partial<Parameters<typeof ThreadSelectionBar>[0]> = {}) => {
  const props = {
    count: 1,
    allPinned: false,
    allSettled: false,
    allSnoozed: false,
    onTogglePinned: vi.fn(),
    onSettle: vi.fn(),
    onToggleSnoozed: vi.fn(),
    onClear: vi.fn(),
    t: (key: string, params?: { readonly count?: number }) => (params?.count === undefined ? key : `${key}:${String(params.count)}`),
    ...overrides,
  }
  render(
    <TooltipProvider>
      <ThreadSelectionBar {...props} />
    </TooltipProvider>,
  )
  return props
}

describe('the selection bar under the thread list', () => {
  it('names its verbs, the row menu\'s Pin, Done and Snooze, even in the default 200px column (round ten)', () => {
    mount()
    const bar = screen.getByRole('toolbar', { name: 'threadSidebarSelection' })
    // The bar was three unlabelled icons, one of them Archive, which the row menu keeps under More.
    const verbs = ['threadSidebarPin', 'threadSidebarSettle', 'threadSidebarPark'].map(name => screen.getByRole('button', { name }))
    for (const verb of verbs) {
      expect(verb.querySelector('svg')).not.toBeNull()
      expect(verb.querySelector('.dshx\\:sr-only, [class*="sr-only"]')).toBeNull()
    }
    expect(screen.queryByRole('button', { name: 'threadSidebarArchive' })).toBeNull()
    expect(bar.querySelector('[data-selection-verbs]')?.childElementCount).toBe(3)
  })

  it('runs each verb and clears the selection', () => {
    const props = mount({ allPinned: true, allSnoozed: true })
    fireEvent.click(screen.getByRole('button', { name: 'threadSidebarUnpin' }))
    fireEvent.click(screen.getByRole('button', { name: 'threadSidebarSettle' }))
    fireEvent.click(screen.getByRole('button', { name: 'threadSidebarUnpark' }))
    fireEvent.click(screen.getByRole('button', { name: 'threadSidebarClearSelection' }))
    expect(props.onTogglePinned).toHaveBeenCalledOnce()
    expect(props.onSettle).toHaveBeenCalledOnce()
    expect(props.onToggleSnoozed).toHaveBeenCalledOnce()
    expect(props.onClear).toHaveBeenCalledOnce()
  })
  it('says how to extend the selection in the kit tooltip, not a native title', () => {
    vi.stubGlobal('ResizeObserver', SilentResizeObserver)
    mount()
    const bar = screen.getByRole('toolbar', { name: 'threadSidebarSelection' })
    expect(bar.hasAttribute('title')).toBe(false)
    fireEvent.focus(screen.getByRole('button', { name: 'threadSidebarSettle' }))
    expect(screen.getByRole('tooltip').textContent).toContain('threadSidebarSelectionHint')
  })
})
