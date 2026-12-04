// @vitest-environment jsdom
import type { RenderEntry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { act, cleanup, render } from '@testing-library/react'
import { createRef, type RefObject } from 'react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { NewerRowsSentinel } from '../src/native/chat/newer-rows-sentinel.js'
import { chatRenderKey } from '../src/native/chat/render-entry.js'
import { TranscriptWindow, useTranscriptWindow } from '../src/transcript-window.js'

/** jsdom has no IntersectionObserver; report every observed target in view, as for a short window. */
class InViewObserver {
  constructor(private readonly callback: (records: { isIntersecting: boolean }[]) => void) {}
  observe(): void {
    queueMicrotask(() => this.callback([{ isIntersecting: true }]))
  }
  disconnect(): void {}
}

// SAFETY: test rows only need the `kind`/`key` shape the window reads; keys are opaque brands at runtime.
const rows = (count: number): RenderEntry[] => Array.from({ length: count }, (_, index) => ({ kind: 'node', key: `n${String(index)}` }) as RenderEntry)
const seqOf = (entry: RenderEntry): number | undefined => (entry.kind === 'node' ? Number(entry.key.slice(1)) : undefined)
const keyOf = (entry: RenderEntry): string => (entry.kind === 'node' ? entry.key : '')

const Harness = ({
  entries,
  following,
  anchor,
  listRef,
}: {
  entries: readonly RenderEntry[]
  following: { current: boolean }
  anchor: string | null
  listRef: RefObject<HTMLDivElement>
}) => {
  const transcript = useTranscriptWindow({
    ready: true,
    following: () => following.current,
    entries,
    seqOf,
    members: () => [],
    savedAnchor: () => anchor,
    hasMore: false,
    loadOlder: () => {},
    loadThrough: () => Promise.resolve(),
  })
  return (
    <div ref={listRef}>
      {transcript.entries.map(entry => (
        <div key={chatRenderKey(entry)} data-row={keyOf(entry)} />
      ))}
      <NewerRowsSentinel listRef={listRef} hiddenNewer={transcript.hiddenNewer} onVisible={transcript.loadNewer} />
      <output data-hidden-newer={String(transcript.hiddenNewer)} />
    </div>
  )
}

const mount = (count: number, anchor: string | null = 'n0') => {
  const listRef = createRef<HTMLDivElement>()
  const following = { current: false }
  const view = render(<Harness entries={rows(count)} following={following} anchor={anchor} listRef={listRef} />)
  return { view, listRef, following }
}
const rendered = (view: ReturnType<typeof mount>['view']): string[] =>
  [...view.container.querySelectorAll('[data-row]')].map(row => row.getAttribute('data-row') ?? '')
const hiddenNewer = (view: ReturnType<typeof mount>['view']): number =>
  Number(view.container.querySelector('[data-hidden-newer]')?.getAttribute('data-hidden-newer') ?? Number.NaN)
const pageDown = async (listRef: RefObject<HTMLDivElement>): Promise<void> => {
  const list = listRef.current
  if (list === null) throw new Error('no list')
  await act(async () => {
    list.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 }))
  })
}

beforeAll(() => {
  Object.assign(globalThis, { IntersectionObserver: InViewObserver })
})
afterEach(cleanup)

describe('a reader parked at a historical row', () => {
  it('mounts the bounded window around that row, not the newest rows', () => {
    const { view } = mount(1000)
    expect(rendered(view)).toHaveLength(TranscriptWindow.pinnedRows)
    expect(rendered(view)[0]).toBe('n0')
    expect(hiddenNewer(view)).toBe(1000 - TranscriptWindow.pinnedRows)
  })

  it('pages down to the newest row, one bounded window at a time', async () => {
    const { view, listRef } = mount(1000)
    let steps = 0
    while (hiddenNewer(view) > 0 && steps < 60) {
      await pageDown(listRef)
      expect(rendered(view).length).toBeLessThanOrEqual(TranscriptWindow.pinnedRows)
      steps += 1
    }
    expect(hiddenNewer(view)).toBe(0)
    expect(rendered(view).at(-1)).toBe('n999')
  })
})

describe('a reader who left the tail', () => {
  it('keeps the rows that keep arriving off the mounted window', () => {
    const listRef = createRef<HTMLDivElement>()
    const following = { current: true }
    const tree = (entries: RenderEntry[]) => <Harness entries={entries} following={following} anchor={null} listRef={listRef} />
    const view = render(tree(rows(1000)))
    expect(rendered(view).at(-1)).toBe('n999')
    following.current = false
    view.rerender(tree(rows(1000)))
    view.rerender(tree(rows(1200)))
    expect(rendered(view)).toHaveLength(TranscriptWindow.pinnedRows)
    // The window holds the row the reader left the tail on, so rows that arrived after it stay off the DOM.
    expect(rendered(view).at(-1)).toBe('n1095')
    expect(hiddenNewer(view)).toBe(104)
  })
})
