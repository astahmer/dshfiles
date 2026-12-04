// @vitest-environment jsdom
import type { RenderEntry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import { act, renderHook } from '@testing-library/react'
import { createElement, StrictMode, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { TranscriptWindow, useTranscriptWindow } from '../src/transcript-window.ts'

// SAFETY: test rows only need the `kind`/`key` shape the window reads; keys are opaque brands at runtime.
const rows = (count: number, offset = 0): RenderEntry[] =>
  Array.from({ length: count }, (_, index) => ({ kind: 'node', key: `n${index + offset}` }) as RenderEntry)
const seqOf = (entry: RenderEntry): number => (Number(entry.key.slice(1)) + 1) * 10

const strict = ({ children }: { readonly children: ReactNode }) => createElement(StrictMode, null, children)

const renderWindow = (initial: {
  entries: RenderEntry[]
  anchor?: string | null
  hasMore?: boolean
  following?: boolean
  rejectThrough?: boolean
  strict?: boolean
}) => {
  const loadOlder = vi.fn()
  const following = { current: initial.following ?? false }
  const loadThrough = vi.fn((_seq: SessionSeq) => (initial.rejectThrough === true ? Promise.reject(new Error('refused')) : Promise.resolve()))
  const options = initial.strict === true ? { initialProps: { entries: initial.entries }, wrapper: strict } : { initialProps: { entries: initial.entries } }
  const hook = renderHook(
    (props: { entries: RenderEntry[] }) =>
      useTranscriptWindow({
        ready: true,
        following: () => following.current,
        entries: props.entries,
        seqOf,
        members: () => [],
        savedAnchor: () => initial.anchor ?? null,
        hasMore: initial.hasMore ?? false,
        loadOlder,
        loadThrough,
      }),
    options,
  )
  return { ...hook, following, loadOlder, loadThrough }
}

describe('TranscriptWindow', () => {
  it('mounts the latest rows first and widens toward older rows', () => {
    const view = renderWindow({ entries: rows(100) })
    expect(view.result.current.entries[0]?.key).toBe('n76')
    expect(view.result.current.hidden).toBe(76)
    expect(view.result.current.hiddenNewer).toBe(0)
    expect(view.result.current.hasMore).toBe(true)
    expect(view.result.current.newerSeq).toBeNull()

    act(() => view.result.current.loadOlder())
    expect(view.result.current.entries[0]?.key).toBe('n52')
    expect(view.result.current.entries).toHaveLength(48)
    expect(view.loadOlder).not.toHaveBeenCalled()
  })

  it('asks the Host for older pages only once every loaded row is mounted', () => {
    const view = renderWindow({ entries: rows(30), hasMore: true })
    act(() => view.result.current.loadOlder())
    expect(view.result.current.hidden).toBe(0)
    expect(view.loadOlder).not.toHaveBeenCalled()

    act(() => view.result.current.loadOlder())
    expect(view.loadOlder).toHaveBeenCalledOnce()
  })

  it('keeps the rows the reader sees mounted while newer rows stream in', () => {
    const view = renderWindow({ entries: rows(100) })
    view.rerender({ entries: rows(110) })
    expect(view.result.current.entries[0]?.key).toBe('n76')
    expect(view.result.current.entries).toHaveLength(34)
  })

  it('slides with the newest rows while the reader follows them', () => {
    const view = renderWindow({ entries: rows(100), following: true })
    view.rerender({ entries: rows(110) })
    expect(view.result.current.entries[0]?.key).toBe('n86')
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.openingRows)
    expect(view.result.current.hasNewer).toBe(false)
  })

  it('bounds the mounted rows around a restored anchor while newer rows stream in', () => {
    const view = renderWindow({ entries: rows(1000), anchor: '["n10","response"]' })
    expect(view.result.current.entries[0]?.key).toBe('n0')
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
    expect(view.result.current.entries.at(-1)?.key).toBe('n119')
    expect(view.result.current.newerSeq).toBe(1210)
    expect(view.result.current.entries.findIndex(entry => entry.key === 'n10')).toBe(10)
    expect(view.result.current.hidden).toBe(0)
    expect(view.result.current.hiddenNewer).toBe(1000 - TranscriptWindow.pinnedRows)
    expect(view.result.current.hasNewer).toBe(true)

    view.rerender({ entries: rows(2000) })
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
    expect(view.result.current.entries.findIndex(entry => entry.key === 'n10')).toBe(10)
    expect(view.result.current.entries[0]?.key).toBe('n0')
  })

  it('pages newer toward the tail and returns to the newest row', () => {
    const view = renderWindow({ entries: rows(1000), anchor: '["n10","response"]' })
    act(() => view.result.current.loadNewer())
    expect(view.result.current.entries[0]?.key).toBe('n24')
    expect(view.result.current.hidden).toBe(24)
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)

    act(() => view.result.current.returnToTail())
    expect(view.result.current.entries[0]?.key).toBe('n976')
    expect(view.result.current.entries.at(-1)?.key).toBe('n999')
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.openingRows)
    expect(view.result.current.newerSeq).toBeNull()
    expect(view.result.current.hasNewer).toBe(false)
    expect(view.result.current.hiddenNewer).toBe(0)

    view.rerender({ entries: rows(1010) })
    expect(view.result.current.entries.at(-1)?.key).toBe('n1009')
  })

  it('pages newer until the newest rows mount, then follows them again', () => {
    const view = renderWindow({ entries: rows(200), anchor: '["n0","response"]' })
    let moved = 0
    for (let step = 0; step < 16 && view.result.current.hasNewer; step++)
      act(() => {
        if (view.result.current.loadNewer()) moved += 1
      })
    expect(moved).toBe(4)
    expect(view.result.current.entries.at(-1)?.key).toBe('n199')
    expect(view.result.current.hasNewer).toBe(false)
    let again = true
    act(() => {
      again = view.result.current.loadNewer()
    })
    expect(again).toBe(false)

    act(() => view.result.current.keepTail())
    view.rerender({ entries: rows(210) })
    expect(view.result.current.entries.at(-1)?.key).toBe('n209')
  })

  it('keeps the first mounted row when the reader leaves the tail, even if rows arrive in the same commit', () => {
    const view = renderWindow({ entries: rows(100), following: true })
    expect(view.result.current.entries[0]?.key).toBe('n76')

    view.following.current = false
    act(() => view.rerender({ entries: rows(1100) }))
    expect(view.result.current.entries[0]?.key).toBe('n76')
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
    expect(view.result.current.hasNewer).toBe(true)
  })

  it('keeps the pinned tail row when a double-rendered commit reports the reader left', () => {
    const view = renderWindow({ entries: rows(1000), anchor: '["n10","response"]', strict: true })
    act(() => view.result.current.returnToTail())
    expect(view.result.current.entries[0]?.key).toBe('n976')

    view.following.current = true
    act(() => view.rerender({ entries: rows(1000) }))
    view.following.current = false
    act(() => view.rerender({ entries: rows(1400) }))
    expect(view.result.current.entries[0]?.key).toBe('n976')
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
  })

  it('holds the reading position after an explicit return to the tail, once the reader scrolls up', () => {
    const view = renderWindow({ entries: rows(1000), anchor: '["n10","response"]' })
    act(() => view.result.current.returnToTail())
    expect(view.result.current.entries[0]?.key).toBe('n976')

    view.following.current = true
    act(() => view.rerender({ entries: rows(1000) }))
    view.following.current = false
    act(() => view.rerender({ entries: rows(1400) }))
    expect(view.result.current.entries[0]?.key).toBe('n976')
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
  })

  it('keeps a bounded window after reading up, and drops it when the reader returns to the newest row', () => {
    const view = renderWindow({ entries: rows(400) })
    while (view.result.current.hidden > 0) act(() => view.result.current.loadOlder())
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)

    act(() => view.result.current.keepTail())
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
    expect(view.result.current.entries.at(-1)?.key).toBe('n399')
    expect(view.result.current.hasMore).toBe(true)

    view.rerender({ entries: rows(430) })
    act(() => view.result.current.keepTail())
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
    expect(view.result.current.entries.at(-1)?.key).toBe('n429')
  })

  it('keeps the rows an opening fill mounted when the reader is back on the newest row', () => {
    const view = renderWindow({ entries: rows(200), following: true, hasMore: true })
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.openingRows)

    for (let step = 0; step < TranscriptWindow.openingFillSteps; step++) act(() => view.result.current.loadOlder())
    expect(view.result.current.hidden).toBe(104)
    expect(view.result.current.entries).toHaveLength(96)

    act(() => view.result.current.keepTail())
    expect(view.result.current.entries).toHaveLength(96)
    expect(view.result.current.hidden).toBe(104)
    expect(view.result.current.entries.at(-1)?.key).toBe('n199')
  })

  it('keeps the visible rows when a large Host page arrives above them', () => {
    const view = renderWindow({ entries: rows(200), hasMore: true })
    while (view.result.current.hidden > 0) act(() => view.result.current.loadOlder())
    expect(view.result.current.entries[0]?.key).toBe('n0')

    view.rerender({ entries: [...rows(500, -500), ...rows(200)] })
    expect(view.result.current.entries[0]?.key).toBe('n0')
    expect(view.result.current.hidden).toBe(500)
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)

    act(() => view.result.current.loadOlder())
    expect(view.result.current.entries[0]?.key).toBe('n-24')
  })

  it('widens to a Turn jump target without asking the Host when the row is loaded', async () => {
    const view = renderWindow({ entries: rows(100) })
    await act(() => view.result.current.loadThrough(SessionSeq(205)))
    expect(view.result.current.entries[0]?.key).toBe('n0')
    expect(view.result.current.entries).toHaveLength(100)
    expect(view.loadThrough).not.toHaveBeenCalled()
  })

  it('re-pins a bounded window on a loaded Turn that sits outside it', async () => {
    const view = renderWindow({ entries: rows(1000), anchor: '["n10","response"]' })
    await act(() => view.result.current.loadThrough(SessionSeq(9950)))
    expect(view.loadThrough).not.toHaveBeenCalled()
    expect(view.result.current.entries[0]?.key).toBe(`n${1000 - TranscriptWindow.pinnedRows}`)
    expect(view.result.current.entries.at(-1)?.key).toBe('n999')
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
    expect(view.result.current.entries.some(entry => entry.key === 'n994')).toBe(true)
  })

  it('asks the Host for history beyond the loaded rows without mounting every loaded row', async () => {
    const view = renderWindow({ entries: rows(1000), anchor: '["n500","response"]', hasMore: true })
    await act(() => view.result.current.loadThrough(SessionSeq(5)))
    expect(view.loadThrough).toHaveBeenCalledWith(5)
    expect(view.result.current.hidden).toBe(0)
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
    expect(view.result.current.entries[0]?.key).toBe('n0')

    act(() => view.rerender({ entries: [...rows(50, -50), ...rows(1000)] }))
    expect(view.result.current.entries[0]?.key).toBe('n-2')
    expect(view.result.current.entries).toHaveLength(TranscriptWindow.pinnedRows)
    expect(view.result.current.hidden).toBe(48)
  })

  it('drops a pending jump when the reader returns to the tail', async () => {
    const view = renderWindow({ entries: rows(1000), hasMore: true, following: true })
    await act(() => view.result.current.loadThrough(SessionSeq(5)))
    expect(view.loadThrough).toHaveBeenCalledWith(5)
    expect(view.result.current.hidden).toBe(0)

    act(() => view.result.current.returnToTail())
    expect(view.result.current.hidden).toBe(976)

    act(() => view.rerender({ entries: [...rows(50, -50), ...rows(1000)] }))
    expect(view.result.current.entries[0]?.key).toBe('n976')
    expect(view.result.current.entries.at(-1)?.key).toBe('n999')
  })

  it('restores the reading window when the Host refuses a jump beyond the loaded rows', async () => {
    const view = renderWindow({ entries: rows(1000), anchor: '["n500","response"]', hasMore: true, rejectThrough: true })
    expect(view.result.current.entries[0]?.key).toBe('n476')

    await act(async () => {
      await view.result.current.loadThrough(SessionSeq(5)).catch(() => undefined)
    })
    expect(view.result.current.entries[0]?.key).toBe('n476')

    act(() => view.rerender({ entries: [...rows(50, -50), ...rows(1000)] }))
    expect(view.result.current.entries[0]?.key).toBe('n476')
    expect(view.result.current.hasNewer).toBe(true)
  })

  it('keeps every member of a group mounted last in the scroll order', () => {
    const order = ['a', 'g1', 'g2', 'g3', 'b', 'c']
    const seqs = new Map([
      ['a', 10],
      ['g1', 20],
      ['g2', 30],
      ['g3', 40],
      ['b', 50],
      ['c', 60],
    ])
    const mounted = TranscriptWindow.mountedOrder({ order, seqOf: key => seqs.get(key), firstSeq: 20, newerSeq: 50 })
    expect(mounted).toEqual(['g1', 'g2', 'g3'])
    expect(TranscriptWindow.mountedOrder({ order, seqOf: key => seqs.get(key), firstSeq: null, newerSeq: null })).toBe(order)
  })

  it('reports the first hidden row after a group mounted last', () => {
    // SAFETY: shape-only test rows, as above.
    const group = { kind: 'group', key: 'g' } as RenderEntry
    const entries = [...rows(119), group, ...rows(10, 200)]
    const view = renderWindow({ entries, anchor: 'n0' })
    expect(view.result.current.entries.at(-1)).toBe(group)
    expect(view.result.current.newerSeq).toBe(2010)
  })

  it('opens with a restored reading anchor mounted', () => {
    const view = renderWindow({ entries: rows(100), anchor: '["n40","response"]' })
    expect(view.result.current.entries[0]?.key).toBe('n16')
  })

  it('recognizes the anchor keys of a node, a node part and a group', () => {
    const members = (): readonly string[] => ['m1', 'm2']
    // SAFETY: shape-only test rows, as above.
    const node = { kind: 'node', key: 'n1' } as RenderEntry
    // SAFETY: shape-only test rows, as above.
    const group = { kind: 'group', key: 'g1' } as RenderEntry
    expect(TranscriptWindow.holdsAnchor(node, 'n1', members)).toBe(true)
    expect(TranscriptWindow.holdsAnchor(node, '["n1","process"]', members)).toBe(true)
    expect(TranscriptWindow.holdsAnchor(node, 'n10', members)).toBe(false)
    expect(TranscriptWindow.holdsAnchor(group, 'group:g1', members)).toBe(true)
    expect(TranscriptWindow.holdsAnchor(group, '["m2","response"]', members)).toBe(true)
  })
})
