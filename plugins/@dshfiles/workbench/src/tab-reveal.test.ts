import { createDockview, type DockviewApi } from 'dockview-react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { revealOffset, revealTarget, TabReveal } from './tab-reveal.js'

const disposers: Array<() => void> = []

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView ??= () => undefined
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const createApi = (): DockviewApi => {
  const element = document.createElement('div')
  document.body.append(element)
  const api = createDockview(element, { createComponent: () => ({ element: document.createElement('div'), init: () => undefined }) })
  api.layout(500, 300)
  disposers.push(() => api.dispose())
  return api
}

const rect = (left: number, right: number): DOMRect => ({
  left,
  right,
  top: 0,
  bottom: 20,
  width: right - left,
  height: 20,
  x: left,
  y: 0,
  toJSON: () => ({}),
})

const pinnedScroll = (strip: HTMLElement, scrollWidth = 500, clientWidth = 100): void => {
  Object.defineProperty(strip, 'scrollWidth', { configurable: true, value: scrollWidth })
  Object.defineProperty(strip, 'clientWidth', { configurable: true, value: clientWidth })
}

const groupParts = (api: DockviewApi) => {
  const panel = api.panels[0]
  if (panel === undefined) throw new Error('Missing panel')
  const strip = panel.group.element.querySelector<HTMLElement>('.dv-tabs-container')
  const tab = panel.group.element.querySelector<HTMLElement>('.dv-tabs-container > .dv-tab.dv-active-tab')
  if (strip === null || tab === null) throw new Error('Missing tab strip')
  return { group: panel.group, strip, tab }
}

const openOverflowingTab = (api: DockviewApi) => {
  api.addPanel({ id: 'first', component: 'body', title: 'First' })
  const parts = groupParts(api)
  vi.spyOn(parts.strip, 'getBoundingClientRect').mockReturnValue(rect(0, 100))
  vi.spyOn(parts.tab, 'getBoundingClientRect').mockReturnValue(rect(120, 200))
  pinnedScroll(parts.strip)
  return parts
}

describe('revealOffset', () => {
  it('asks for the pixels a clipped tab misses, and nothing when it fits', () => {
    expect(revealOffset(rect(0, 100), rect(20, 80))).toBe(0)
    expect(revealOffset(rect(0, 100), rect(-30, 40))).toBe(-30)
    expect(revealOffset(rect(0, 100), rect(80, 160))).toBe(60)
  })

  it('ignores sub-pixel clipping', () => {
    expect(revealOffset(rect(0, 100), rect(20, 100.4))).toBe(0)
  })
})

describe('revealTarget', () => {
  const view = (scrollLeft: number) => ({ scrollLeft, clientWidth: 300, scrollWidth: 1000 })
  // Ten 100px tabs, so a 300px strip shows three.
  const tabs = Array.from({ length: 10 }, (_, index) => ({ start: index * 100, end: index * 100 + 100 }))

  it('scrolls a selected tab past the end into view without cutting the first visible tab', () => {
    // Right-aligning tab 7 alone would leave the start at 500: whole tabs 5, 6, 7.
    expect(revealTarget(view(0), tabs, 7)).toBe(500)
    // Six 120px tabs: right-aligning tab 4 (480-600) starts at 300, inside tab 2 ("vigation"); start at tab 3 instead.
    const wide = Array.from({ length: 6 }, (_, index) => ({ start: index * 120, end: index * 120 + 120 }))
    expect(revealTarget({ ...view(0), scrollWidth: 720 }, wide, 4)).toBe(360)
  })

  it('snaps a start edge that cuts a tab mid-word back to that tab when the selected one still fits', () => {
    // Scrolled to 450: tab 4 is cut, tab 5 is selected and whole; showing all of tab 4 keeps tab 5 inside.
    expect(revealTarget(view(450), tabs, 5)).toBe(400)
  })

  it('snaps forward past a cut tab when showing it would push the selected tab out', () => {
    // Scrolled to 450 with tab 6 selected (600-700): showing tab 4 from 400 would end at 700, so it still fits.
    expect(revealTarget(view(450), tabs, 6)).toBe(400)
    // With a narrower strip, it does not: start at tab 5 instead.
    expect(revealTarget({ scrollLeft: 450, clientWidth: 250, scrollWidth: 1000 }, tabs, 6)).toBe(500)
  })

  it('scrolls back to a selected tab before the start edge', () => {
    expect(revealTarget(view(650), tabs, 2)).toBe(200)
  })

  it('never scrolls past the end', () => {
    expect(revealTarget(view(0), tabs, 9)).toBe(700)
  })
})

describe('TabReveal', () => {
  it('reveals the selected tab when another tab is selected or a tab opens (R3)', () => {
    const api = createApi()
    api.addPanel({ id: 'first', component: 'body', title: 'First' })
    disposers.push(TabReveal.retain(api))
    const reveal = vi.spyOn(TabReveal, 'reveal')
    api.addPanel({ id: 'second', component: 'body', title: 'Second' })
    expect(reveal).toHaveBeenCalled()
    reveal.mockClear()
    api.getPanel('first')?.api.setActive()
    expect(reveal).toHaveBeenCalled()
    reveal.mockClear()
    // A chooser that closes once its view is seated shifts the tabs after it.
    api.getPanel('second')?.api.close()
    expect(reveal).toHaveBeenCalled()
  })

  it('scrolls the strip itself once the layout settles, and never an ancestor', () => {
    const api = createApi()
    const { group, strip } = openOverflowingTab(api)
    const scrollIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView')
    TabReveal.reveal(group)
    expect(strip.scrollLeft).toBe(0)
    vi.advanceTimersByTime(100)
    expect(strip.scrollLeft).toBe(100)
    expect(document.body.scrollLeft).toBe(0)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('waits for the last mounting part instead of correcting each one', () => {
    const api = createApi()
    const { group, strip } = openOverflowingTab(api)
    TabReveal.reveal(group)
    vi.advanceTimersByTime(50)
    TabReveal.reveal(group)
    vi.advanceTimersByTime(50)
    expect(strip.scrollLeft).toBe(0)
    vi.advanceTimersByTime(60)
    expect(strip.scrollLeft).toBe(100)
  })

  it('never scrolls past what the strip can scroll', () => {
    const api = createApi()
    const { group, strip, tab } = openOverflowingTab(api)
    vi.spyOn(tab, 'getBoundingClientRect').mockReturnValue(rect(900, 980))
    pinnedScroll(strip, 250, 100)
    TabReveal.reveal(group)
    vi.advanceTimersByTime(100)
    expect(strip.scrollLeft).toBe(150)
  })

  it('re-reveals every group on window resize, and stops after disposal', () => {
    const api = createApi()
    openOverflowingTab(api)
    const disposed = TabReveal.retain(api)
    const reveal = vi.spyOn(TabReveal, 'reveal')
    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(100)
    expect(reveal).toHaveBeenCalled()
    disposed()
    reveal.mockClear()
    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(100)
    expect(reveal).not.toHaveBeenCalled()
  })
})
