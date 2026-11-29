import { describe, expect, it } from 'vitest'
import { createRecentThreads, recentThreadOptions, type SessionListSource } from './recent-threads.js'

const row = (id: string, updatedAt: number, extra: Record<string, unknown> = {}) => ({ id, displayTitle: `Thread ${id}`, updatedAt, ...extra })
const list = (...rows: ReadonlyArray<ReturnType<typeof row>>) => ({
  ids: rows.map(each => each.id),
  byId: Object.fromEntries(rows.map(each => [each.id, each])),
})

describe('recentThreadOptions', () => {
  it('offers threads most recent first, without blank drafts or side chats', () => {
    const snapshot = list(row('a', 1), row('b', 3), row('draft', 9, { blank: true }), row('side', 8, { title: 'btw · aside' }), row('c', 2))
    expect(recentThreadOptions(snapshot).map(option => option.id)).toEqual(['b', 'c', 'a'])
  })

  it('keeps the shown thread in the list when it is older than the limit', () => {
    const snapshot = list(row('a', 1), row('b', 2), row('c', 3))
    expect(recentThreadOptions(snapshot, 'a', 2).map(option => option.id)).toEqual(['c', 'b', 'a'])
  })

  it('skips an unreadable row instead of dropping the list, and names an untitled thread', () => {
    const snapshot = { ids: ['odd', 'x'], byId: { odd: { id: 'odd' }, x: { id: 'x', updatedAt: 1 } } }
    expect(recentThreadOptions(snapshot)).toEqual([{ id: 'x', title: 'New thread' }])
    expect(recentThreadOptions(null)).toEqual([])
  })
})

describe('createRecentThreads', () => {
  const source = (initial: object): SessionListSource & { set(next: object): void } => {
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
