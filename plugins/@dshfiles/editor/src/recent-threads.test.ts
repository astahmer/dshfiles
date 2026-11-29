import { describe, expect, it } from 'vitest'
import { createRecentThreads, RecentThreads, type SessionListSource, type ThreadRow } from './recent-threads.js'

const row = (id: string, updatedAt: number, extra: Partial<ThreadRow> = {}) => ({ id, displayTitle: `Thread ${id}`, updatedAt, ...extra })
const list = (...rows: ReadonlyArray<ReturnType<typeof row>>) => ({
  ids: rows.map(each => each.id),
  byId: Object.fromEntries(rows.map(each => [each.id, each])),
})
/** A Client sessions-list snapshot, as these tests build it. */
type SessionList = ReturnType<typeof list>

describe('RecentThreads.options', () => {
  it('offers threads most recent first, without blank drafts or side chats', () => {
    const snapshot = list(row('a', 1), row('b', 3), row('draft', 9, { blank: true }), row('side', 8, { title: 'btw · aside' }), row('c', 2))
    expect(RecentThreads.options(RecentThreads.decodeRows(snapshot)).map(option => option.id)).toEqual(['b', 'c', 'a'])
  })

  it('keeps the shown thread in the list when it is older than the limit', () => {
    const snapshot = list(row('a', 1), row('b', 2), row('c', 3))
    expect(RecentThreads.options(RecentThreads.decodeRows(snapshot), 'a', 2).map(option => option.id)).toEqual(['c', 'b', 'a'])
  })

  it('skips an unreadable row instead of dropping the list, and names an untitled thread', () => {
    const snapshot = { ids: ['odd', 'x'], byId: { odd: { id: 'odd' }, x: { id: 'x', updatedAt: 1 } } }
    expect(RecentThreads.options(RecentThreads.decodeRows(snapshot))).toEqual([{ id: 'x', title: 'New thread' }])
    expect(RecentThreads.decodeRows(null)).toEqual([])
  })
})

describe('createRecentThreads', () => {
  const source = (initial: SessionList): SessionListSource & { set(next: SessionList): void } => {
    let snapshot = initial
    const listeners = new Set<() => void>()
    return {
      getSnapshot: () => snapshot,
      subscribe: listener => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      set: next => {
        snapshot = next
        for (const listener of listeners) listener()
      },
    }
  }

  it('names the most recent thread for a Files or Artifacts page opened before any thread was on screen (R5)', () => {
    const sessions = source(list(row('a', 1), row('b', 2)))
    const recent = createRecentThreads(sessions, () => undefined)
    expect(recent.mostRecent()).toBe('b')
    sessions.set(list(row('a', 5), row('b', 2)))
    expect(recent.mostRecent()).toBe('a')
    sessions.set(list())
    expect(recent.mostRecent()).toBeUndefined()
  })

  it('returns the same options for the same list snapshot, so React sees a stable value', () => {
    const sessions = source(list(row('a', 1)))
    const recent = createRecentThreads(sessions, () => 'a')
    expect(recent.options()).toBe(recent.options())
  })
})
