// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { NewerRowsSentinel } from '../src/native/chat/newer-rows-sentinel.js'

/** jsdom has no IntersectionObserver; report every observed target in view, as for rows shorter than the viewport. */
class InViewObserver {
  static observed = 0
  constructor(private readonly callback: (records: { isIntersecting: boolean }[]) => void) {}
  observe(): void {
    InViewObserver.observed += 1
    queueMicrotask(() => this.callback([{ isIntersecting: true }]))
  }
  disconnect(): void {}
}

/** Reports nothing in view, so only a gesture toward the newer rows can reach them. */
class OutOfViewObserver {
  constructor(_callback: (records: { isIntersecting: boolean }[]) => void) {}
  observe(): void {}
  disconnect(): void {}
}

const touch = (type: string, clientY: number): Event => Object.assign(new Event(type), { touches: [{ clientY }] })

const renderSentinel = (hiddenNewer: number) => {
  const list = document.createElement('div')
  document.body.append(list)
  let calls = 0
  const onVisible = () => {
    calls += 1
  }
  const listRef = { current: list }
  const sentinel = (hidden: number) => <NewerRowsSentinel listRef={listRef} hiddenNewer={hidden} onVisible={onVisible} />
  const view = render(sentinel(hiddenNewer), { container: list })
  return { list, listRef, view, sentinel, calls: () => calls }
}

const wheel = (list: HTMLElement) => {
  list.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 }))
}

beforeAll(() => {
  Object.assign(globalThis, { IntersectionObserver: InViewObserver })
})
afterEach(cleanup)

describe('newer rows of a bounded transcript window', () => {
  it('mounts nothing on its own while the reader has not moved down', async () => {
    const rendered = renderSentinel(48)
    await act(async () => {})
    expect(rendered.calls()).toBe(0)
  })

  it('observes nothing while the window already reaches the newest row', async () => {
    const rendered = renderSentinel(0)
    await act(async () => {})
    wheel(rendered.list)
    expect(rendered.calls()).toBe(0)
  })

  it('takes the next step after a step that still leaves it in view', async () => {
    const rendered = renderSentinel(48)
    await act(async () => {})
    wheel(rendered.list)
    expect(rendered.calls()).toBe(1)
    rendered.view.rerender(rendered.sentinel(24))
    await act(async () => {})
    wheel(rendered.list)
    expect(rendered.calls()).toBe(2)
  })

  it('keeps observing and calls the latest callback when only the callback changes', async () => {
    const rendered = renderSentinel(48)
    await act(async () => {})
    const observed = InViewObserver.observed
    let latest = 0
    rendered.view.rerender(
      <NewerRowsSentinel
        listRef={rendered.listRef}
        hiddenNewer={48}
        onVisible={() => {
          latest += 1
        }}
      />,
    )
    await act(async () => {})
    wheel(rendered.list)
    expect(InViewObserver.observed).toBe(observed)
    expect(rendered.calls()).toBe(0)
    expect(latest).toBe(1)
  })

  it('leaves End to the jump to the newest row instead of paging one step', async () => {
    const rendered = renderSentinel(48)
    await act(async () => {})
    rendered.list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }))
    expect(rendered.calls()).toBe(0)
  })
})

describe('newer rows reached by a gesture', () => {
  it('takes a key toward the newer rows without waiting for the next observation', async () => {
    Object.assign(globalThis, { IntersectionObserver: InViewObserver })
    const rendered = renderSentinel(48)
    await act(async () => {})
    rendered.list.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }))
    expect(rendered.calls()).toBe(1)
  })

  it('takes a finger dragging the rows up', async () => {
    Object.assign(globalThis, { IntersectionObserver: InViewObserver })
    const rendered = renderSentinel(48)
    await act(async () => {})
    rendered.list.dispatchEvent(touch('touchstart', 160))
    rendered.list.dispatchEvent(touch('touchmove', 100))
    expect(rendered.calls()).toBe(1)
  })

  it('takes scrolling down the scrollport', async () => {
    Object.assign(globalThis, { IntersectionObserver: InViewObserver })
    const rendered = renderSentinel(48)
    await act(async () => {})
    // jsdom does not compute layout: scrollTop is a plain property. The first event only records the position.
    rendered.list.dispatchEvent(new Event('scroll'))
    rendered.list.scrollTop = 400
    rendered.list.dispatchEvent(new Event('scroll'))
    expect(rendered.calls()).toBe(1)
  })
})

describe('newer rows reached without observation', () => {
  beforeAll(() => {
    Object.assign(globalThis, { IntersectionObserver: OutOfViewObserver })
  })

  it('waits for the marker rather than paging on a gesture alone', async () => {
    const rendered = renderSentinel(48)
    await act(async () => {})
    wheel(rendered.list)
    expect(rendered.calls()).toBe(0)
  })

  it('ignores a gesture toward the older rows', async () => {
    const rendered = renderSentinel(48)
    await act(async () => {})
    rendered.list.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }))
    rendered.list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))
    rendered.list.dispatchEvent(touch('touchstart', 100))
    rendered.list.dispatchEvent(touch('touchmove', 160))
    expect(rendered.calls()).toBe(0)
  })
})
