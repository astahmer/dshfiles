import type { TerminalViewState } from '@deepseek-ai/dsh-api-terminal-controller/client'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { en } from './native/client/locales.ts'
import { TERMINAL_EMPTY_AFTER_MS, TerminalBody, type TerminalBodyProps } from './native/client/terminal.tsx'

// The waiting branch never builds an emulator; xterm probes a canvas at import, which jsdom lacks.
vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }))

const container = document.createElement('div')
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** A terminal tab whose terminal never reports state: the thread has no workspace to run it in yet. */
const renderWaiting = (openTab: () => void, state?: TerminalViewState): void => {
  const props = {
    useTabInfo: () => ({ tab: { id: 'terminal-1', visible: true, actions: { openTab } } }),
    useTerminal: () => state,
    useTheme: () => ({}),
    view: () => ({ mount: () => () => undefined }),
    t: (key: keyof typeof en) => en[key],
    addExcerpt: () => false,
    excerptOf: () => undefined,
    registerExcerptTarget: () => () => undefined,
    terminalStyles: {},
  }
  // SAFETY: the waiting branch reads only the fields above; the rest of the slot runtime is never touched.
  act(() => root.render(<TerminalBody {...(props as unknown as TerminalBodyProps)} />))
}

it('says what a terminal is for and offers New terminal instead of a blank pane (R5)', () => {
  const openTab = vi.fn()
  renderWaiting(openTab)
  // A tab mounts before its terminal reports: nothing flashes during that moment.
  expect(container.textContent).toBe('')
  act(() => {
    vi.advanceTimersByTime(TERMINAL_EMPTY_AFTER_MS)
  })
  expect(container.querySelector('h2')?.textContent).toBe(en.title)
  expect(container.textContent).toContain(en.notStarted)
  const button = Array.from(container.querySelectorAll('button')).find(candidate => candidate.textContent?.includes(en.new))
  expect(button).toBeDefined()
  act(() => {
    button?.click()
  })
  expect(openTab).toHaveBeenCalledExactlyOnceWith('terminal', { replaceTab: true })
})

it.each([
  ['connected', { phase: 'connected', writable: false } satisfies TerminalViewState],
  ['closing', { phase: 'closing', writable: false } satisfies TerminalViewState],
])('shows the same empty state for a %s terminal with no screen to draw (chooser path, round ten follow-up)', (_phase, state) => {
  const openTab = vi.fn()
  renderWaiting(openTab, state)
  expect(container.textContent).toBe('')
  act(() => {
    vi.advanceTimersByTime(TERMINAL_EMPTY_AFTER_MS)
  })
  expect(container.querySelector('[data-sidebar-terminal-empty]')).not.toBeNull()
  expect(container.textContent).toContain(en.notStarted)
})

it('keeps the loading line, not the empty state, while the terminal environment loads', () => {
  renderWaiting(vi.fn(), { phase: 'loading', writable: false })
  act(() => {
    vi.advanceTimersByTime(TERMINAL_EMPTY_AFTER_MS * 2)
  })
  expect(container.querySelector('[data-sidebar-terminal-empty]')).toBeNull()
  expect(container.textContent).toContain(en.loading)
})
