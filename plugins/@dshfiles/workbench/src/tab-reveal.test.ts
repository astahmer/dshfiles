import { createDockview, type DockviewApi, type DockviewGroupPanel } from 'dockview-react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { revealOffset, revealTarget, STRIP_END_SPACE_PROPERTY, TabReveal } from './tab-reveal.js'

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

const overflowingParts = (group: DockviewGroupPanel) => {
  const strip = group.element.querySelector<HTMLElement>('.dv-tabs-container')
  const tab = group.element.querySelector<HTMLElement>('.dv-tabs-container > .dv-tab.dv-active-tab')
  if (strip === null || tab === null) throw new Error('Missing tab strip')
  vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue(rect(0, 100))
  vi.spyOn(tab, 'getBoundingClientRect').mockReturnValue(rect(120, 200))
  pinnedScroll(strip)
  return { group, strip, tab }
}

/** The first group and its tab strip, measured as the test sets them up. */
const groupParts = (api: DockviewApi) => {
  const group = api.groups[0]
  const strip = group?.element.querySelector<HTMLElement>('.dv-tabs-container') ?? null
  if (group === undefined || strip === null) throw new Error('Missing tab strip')
  return { group, strip }
}

const openOverflowingTab = (api: DockviewApi) => overflowingParts(api.addPanel({ id: 'first', component: 'body', title: 'First' }).group)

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
    expect(revealTarget(view(0), tabs, 7)).toEqual({ scrollLeft: 500, endSpace: 0 })
    // Six 120px tabs: right-aligning tab 4 (480-600) starts at 300, inside tab 2 ("vigation"); start at tab 3 instead.
    const wide = Array.from({ length: 6 }, (_, index) => ({ start: index * 120, end: index * 120 + 120 }))
    expect(revealTarget({ ...view(0), scrollWidth: 720 }, wide, 4)).toEqual({ scrollLeft: 360, endSpace: 0 })
  })

  it('snaps a start edge that cuts a tab mid-word back to that tab when the selected one still fits', () => {
    // Scrolled to 450: tab 4 is cut, tab 5 is selected and whole; showing all of tab 4 keeps tab 5 inside.
    expect(revealTarget(view(450), tabs, 5)).toEqual({ scrollLeft: 400, endSpace: 0 })
  })

  it('snaps forward past a cut tab when showing it would push the selected tab out', () => {
    // Scrolled to 450 with tab 6 selected (600-700): showing tab 4 from 400 would end at 700, so it still fits.
    expect(revealTarget(view(450), tabs, 6)).toEqual({ scrollLeft: 400, endSpace: 0 })
    // With a narrower strip, it does not: start at tab 5 instead.
    expect(revealTarget({ scrollLeft: 450, clientWidth: 250, scrollWidth: 1000 }, tabs, 6)).toEqual({ scrollLeft: 500, endSpace: 0 })
  })

  it('scrolls back to a selected tab before the start edge', () => {
    expect(revealTarget(view(650), tabs, 2)).toEqual({ scrollLeft: 200, endSpace: 0 })
  })

  it('never scrolls past the end', () => {
    expect(revealTarget(view(0), tabs, 9)).toEqual({ scrollLeft: 700, endSpace: 0 })
  })

  it("makes room after the last tab when snapping forward would pass the strip's end (R3 re-walk)", () => {
    // The scratch re-walk at 1440 px: 12 tabs, Inbox (the last) selected, the strip from x=316 to 1341, and a 32 px
    // sliver of the first tab (its close button) left at the start because the strip already sat at its end.
    const screen = [
      [196, 348],
      [348, 442],
      [442, 515],
      [515, 602],
      [602, 697],
      [697, 795],
      [795, 899],
      [899, 988],
      [988, 1068],
      [1068, 1150],
      [1150, 1262],
      [1262, 1341],
    ] as const
    const scrollLeft = 348 - 32 - 196
    const spans = screen.map(([left, right]) => ({ start: left - 316 + scrollLeft, end: right - 316 + scrollLeft }))
    const strip = { scrollLeft, clientWidth: 1341 - 316, scrollWidth: 1341 - 196 }
    expect(revealTarget(strip, spans, 11)).toEqual({ scrollLeft: 152, endSpace: 32 })
  })

  it('needs no end space when the tabs alone can scroll past the cut one', () => {
    expect(revealTarget({ scrollLeft: 450, clientWidth: 250, scrollWidth: 1000 }, tabs, 6).endSpace).toBe(0)
  })
})

describe('TabReveal', () => {
  it('gives the strip end space and scrolls past the sliver when the last tab is selected (R3 re-walk)', () => {
    const api = createApi()
    api.addPanel({ id: 'first', component: 'body', title: 'First' })
    api.addPanel({ id: 'second', component: 'body', title: 'Second' })
    const { group, strip } = groupParts(api)
    const [first, second] = Array.from(strip.querySelectorAll<HTMLElement>(':scope > .dv-tab'))
    if (first === undefined || second === undefined) throw new Error('Missing tabs')
    // A 100 px strip at its end (scrolled 30 of 30): the first tab shows a 50 px sliver, the selected last tab is whole.
    strip.scrollLeft = 30
    pinnedScroll(strip, 130, 100)
    vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue(rect(0, 100))
    vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(rect(-30, 50))
    vi.spyOn(second, 'getBoundingClientRect').mockReturnValue(rect(50, 100))
    TabReveal.reveal(group)
    vi.advanceTimersByTime(100)
    expect(strip.style.getPropertyValue(STRIP_END_SPACE_PROPERTY)).toBe('50px')
    expect(strip.scrollLeft).toBe(80)
  })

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
    const first = openOverflowingTab(api)
    const second = overflowingParts(api.addPanel({ id: 'second', component: 'body', position: { referencePanel: 'first', direction: 'right' } }).group)
    const release = TabReveal.retain(api)
    disposers.push(release)
    window.dispatchEvent(new Event('resize'))
    expect([first.strip.scrollLeft, second.strip.scrollLeft]).toEqual([0, 0])
    vi.advanceTimersByTime(100)
    expect([first.strip.scrollLeft, second.strip.scrollLeft]).toEqual([100, 100])

    window.dispatchEvent(new Event('resize'))
    release()
    vi.advanceTimersByTime(100)
    expect([first.strip.scrollLeft, second.strip.scrollLeft]).toEqual([100, 100])

    window.dispatchEvent(new Event('resize'))
    vi.advanceTimersByTime(100)
    expect([first.strip.scrollLeft, second.strip.scrollLeft]).toEqual([100, 100])
  })

  it('reveals the selected tab after restoring a layout', () => {
    const source = createApi()
    source.addPanel({ id: 'restored', component: 'body' })
    const api = createApi()
    disposers.push(TabReveal.retain(api))
    api.fromJSON(source.toJSON())
    const panel = api.getPanel('restored')
    if (panel === undefined) throw new Error('Missing restored panel')
    const { strip } = overflowingParts(panel.group)
    expect(strip.scrollLeft).toBe(0)
    vi.advanceTimersByTime(100)
    expect(strip.scrollLeft).toBe(100)
  })
})
