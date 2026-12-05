import { createDockview } from 'dockview-react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TabStripEdges } from './tab-strip-edges.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

const strip = (scrollLeft: number, scrollWidth: number, clientWidth: number) => ({ scrollLeft, scrollWidth, clientWidth })

describe('TabStripEdges', () => {
  it('names the edges where tabs are cut off', () => {
    expect(TabStripEdges.clipped(strip(0, 761, 761))).toBeUndefined()
    expect(TabStripEdges.clipped(strip(0, 1172, 761))).toBe('end')
    expect(TabStripEdges.clipped(strip(200, 1172, 761))).toBe('both')
    expect(TabStripEdges.clipped(strip(411, 1172, 761))).toBe('start')
    // Sub-pixel layout leaves a fraction of a pixel that is not a hidden tab.
    expect(TabStripEdges.clipped(strip(0.5, 761.4, 761))).toBeUndefined()
  })

  it('keeps the edge the selected tab sits on sharp, so the selected tab is never the faded one', () => {
    const both = strip(200, 1172, 761)
    expect(TabStripEdges.faded(both)).toBe('both')
    expect(TabStripEdges.faded(both, { start: 300, end: 450 })).toBe('both')
    expect(TabStripEdges.faded(both, { start: 0, end: 223 })).toBe('end')
    expect(TabStripEdges.faded(both, { start: 588, end: 761 })).toBe('start')
    expect(TabStripEdges.faded(strip(411, 1172, 761), { start: 0, end: 150 })).toBeUndefined()
    // A selected tab scrolled out of sight does not keep an edge sharp.
    expect(TabStripEdges.faded(both, { start: -300, end: -100 })).toBe('both')
  })

  it('marks a strip as it scrolls and clears the mark when everything fits', () => {
    const element = document.createElement('div')
    const metrics = { scrollLeft: 0, scrollWidth: 1172, clientWidth: 761 }
    for (const key of ['scrollLeft', 'scrollWidth', 'clientWidth'] as const)
      Object.defineProperty(element, key, { get: () => metrics[key], configurable: true })
    const release = TabStripEdges.watch({ strip: element, requestMark: TabStripEdges.mark })
    expect(element.getAttribute('data-workbench-tabs-clipped')).toBe('end')
    metrics.scrollLeft = 411
    element.dispatchEvent(new Event('scroll'))
    expect(element.getAttribute('data-workbench-tabs-clipped')).toBe('start')
    metrics.scrollLeft = 0
    metrics.scrollWidth = 761
    element.dispatchEvent(new Event('scroll'))
    expect(element.hasAttribute('data-workbench-tabs-clipped')).toBe(false)
    release()
    metrics.scrollWidth = 1172
    element.dispatchEvent(new Event('scroll'))
    expect(element.hasAttribute('data-workbench-tabs-clipped')).toBe(false)
  })

  it('marks a strip once per frame, however many selections and scrolls a thread switch fires', () => {
    const frames: FrameRequestCallback[] = []
    const flush = (): void => {
      for (const callback of frames.splice(0)) callback(0)
    }
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => frames.push(callback))
    vi.stubGlobal('cancelAnimationFrame', () => undefined)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    )
    const host = document.createElement('div')
    document.body.append(host)
    const api = createDockview(host, { createComponent: () => ({ element: document.createElement('div'), init: () => undefined }) })
    api.layout(500, 300)
    api.addPanel({ id: 'first', component: 'body', title: 'First' })
    api.addPanel({ id: 'second', component: 'body', title: 'Second' })
    const strip = api.groups[0]?.element.querySelector<HTMLElement>('.dv-tabs-container')
    if (strip === null || strip === undefined) throw new Error('Missing tab strip')
    const release = TabStripEdges.retain(api)
    flush()
    const marks = vi.spyOn(TabStripEdges, 'mark')
    for (const id of ['first', 'second', 'first', 'second']) {
      api.getPanel(id)?.api.setActive()
      strip.dispatchEvent(new Event('scroll'))
    }
    expect(marks).not.toHaveBeenCalled()
    flush()
    expect(marks.mock.calls).toEqual([[strip]])
    release()
    api.dispose()
  })

  it('observes each strip and tab once, and stops observing a closed tab', () => {
    const observing = new Set<Element>()
    const observeCalls: Element[] = []
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(element: Element): void {
          observeCalls.push(element)
          observing.add(element)
        }
        unobserve(element: Element): void {
          observing.delete(element)
        }
        disconnect(): void {
          observing.clear()
        }
      },
    )
    const host = document.createElement('div')
    document.body.append(host)
    const api = createDockview(host, { createComponent: () => ({ element: document.createElement('div'), init: () => undefined }) })
    api.layout(500, 300)
    api.addPanel({ id: 'first', component: 'body', title: 'First' })
    api.addPanel({ id: 'second', component: 'body', title: 'Second' })
    const strip = api.groups[0]?.element.querySelector<HTMLElement>('.dv-tabs-container')
    if (strip === null || strip === undefined) throw new Error('Missing tab strip')
    const [firstTab, secondTab] = Array.from(strip.children)
    observeCalls.length = 0
    observing.clear()
    const release = TabStripEdges.retain(api)
    expect(observeCalls).toEqual([strip, firstTab, secondTab])
    api.getPanel('first')?.api.setActive()
    api.getPanel('second')?.api.setActive()
    expect(observeCalls).toHaveLength(3)
    api.getPanel('first')?.api.close()
    expect(observing).toEqual(new Set([strip, secondTab]))
    release()
    api.dispose()
  })
})
