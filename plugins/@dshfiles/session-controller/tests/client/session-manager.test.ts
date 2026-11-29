import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionManager } from '../../src/native/client/sessions/manager.js'
import type { SessionRemotes } from '../../src/native/client/sessions/remotes.js'
import type { SessionSummary } from '../../src/native/types.js'

const deferred = <Value>() => {
  const settled = Promise.withResolvers<Value>()
  return { promise: settled.promise, resolve: settled.resolve, reject: settled.reject }
}

const summary = (sessionId: SessionId, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  agentAvailable: true,
  sessionId,
  updatedAt: 1,
  running: false,
  blank: false,
  ...overrides,
})

const listResult = (items: readonly SessionSummary[]): RemoteResult<{ items: readonly SessionSummary[] }> => ({
  ok: true,
  value: { items },
})

const createManager = () => {
  const pulls: ReturnType<typeof deferred<RemoteResult<{ items: readonly SessionSummary[] }>>>[] = []
  const projectionReads: SessionId[] = []
  const created = SessionId('session-created')
  const session = {
    list: () => {
      const pull = deferred<RemoteResult<{ items: readonly SessionSummary[] }>>()
      pulls.push(pull)
      return pull.promise
    },
    create: async () => ({ ok: true as const, value: { sessionId: created } }),
    projections: async (request: { readonly sessionId: SessionId }) => {
      projectionReads.push(request.sessionId)
      return { ok: true as const, value: null }
    },
  }
  // SAFETY: the list, create and projection calls are the exact transport subset these manager paths read.
  const manager = new SessionManager({ session } as unknown as SessionRemotes)
  return { manager, pulls, projectionReads, created }
}

describe('SessionManager list refresh', () => {
  it('keeps one pull flight and lets a reconnect fence the stale one out', async () => {
    const { manager, pulls } = createManager()
    const staleId = SessionId('session-stale')
    const freshId = SessionId('session-fresh')

    const first = manager.refreshList()
    expect(manager.getListSnapshot().state).toBe('loading')
    expect(manager.refreshList()).toBe(first)

    manager.handleConnected()
    const second = manager.refreshList()
    expect(pulls).toHaveLength(2)
    expect(manager.getListSnapshot()).toMatchObject({ state: 'loading', phase: 'pending' })

    pulls[0]?.resolve(listResult([summary(staleId)]))
    await first
    expect(manager.getListSnapshot().items.some(item => item.sessionId === staleId)).toBe(false)
    expect(manager.getListSnapshot().state).toBe('loading')

    pulls[1]?.resolve(listResult([summary(freshId)]))
    await second
    expect(manager.getListSnapshot()).toMatchObject({ state: 'idle', phase: 'ready', error: null })
    expect(manager.getListSnapshot().items.map(item => item.sessionId)).toEqual([freshId])
    await manager.dispose()
  })

  it('leaves no loading state behind when disposed mid-pull', async () => {
    const { manager, pulls } = createManager()
    void manager.refreshList()
    expect(manager.getListSnapshot().state).toBe('loading')

    await manager.dispose()
    expect(manager.getListSnapshot().state).toBe('idle')
    await manager.refreshList()
    expect(pulls).toHaveLength(1)
  })
})

describe('SessionManager provisional records', () => {
  it('keeps one record per identity across defer, discard and finish', async () => {
    const { manager, projectionReads } = createManager()
    const draftId = manager.beginProvisional({ cwd: '/tmp/workspace' })
    expect(manager.creationFor(draftId)).toBeUndefined()
    expect(manager.getListSnapshot().items.map(item => item.sessionId)).toContain(draftId)

    const created = Promise.withResolvers<SessionId>()
    manager.deferCreation(draftId, created.promise, async () => {})
    expect(manager.creationFor(draftId)).toBe(created.promise)
    await manager.refreshProjections(draftId)
    expect(projectionReads).toHaveLength(0)

    manager.discardDeferred(draftId)
    expect(manager.creationFor(draftId)).toBeUndefined()
    expect(manager.getListSnapshot().items.some(item => item.sessionId === draftId)).toBe(false)

    const plainId = manager.beginProvisional({})
    manager.discardDeferred(plainId)
    expect(manager.getListSnapshot().items.some(item => item.sessionId === plainId)).toBe(true)

    const keptId = manager.beginProvisional({})
    const keptCreated = Promise.withResolvers<SessionId>()
    manager.deferCreation(keptId, keptCreated.promise, async () => {})
    manager.finishDeferred(keptId)
    expect(manager.creationFor(keptId)).toBeUndefined()
    manager.discardDeferred(keptId)
    expect(manager.getListSnapshot().items.some(item => item.sessionId === keptId)).toBe(true)
    await manager.dispose()
  })

  it('replaces the creation gate with the created Host row', async () => {
    const { manager, created } = createManager()
    const provisionalId = manager.beginProvisional({})
    const settled = manager.settleProvisional(provisionalId, {})
    expect(manager.creationFor(provisionalId)).toBeDefined()

    await expect(settled).resolves.toMatchObject({ ok: true, value: { sessionId: created } })
    expect(manager.creationFor(provisionalId)).toBeUndefined()
    expect(manager.getListSnapshot().items.some(item => item.sessionId === provisionalId)).toBe(false)
    expect(manager.getListSnapshot().items.some(item => item.sessionId === created)).toBe(true)
    await manager.dispose()
  })
})

describe('SessionManager list projections', () => {
  it('updates only the row whose projection moved and keeps lineage order and depth', async () => {
    const { manager, pulls } = createManager()
    const parent = SessionId('session-parent')
    const child = SessionId('session-child')
    const other = SessionId('session-other')
    const pull = manager.refreshList()
    pulls[0]?.resolve(listResult([summary(other), summary(child, { parentSessionId: parent, origin: 'subagent' }), summary(parent)]))
    await pull
    const before = manager.getListSnapshot().items
    expect(before.map(item => [item.sessionId, item.depth])).toEqual([
      [other, 0],
      [parent, 0],
      [child, 1],
    ])

    manager.handleControlFrame({ type: 'projection', sessionId: child, seq: 3, changes: [{ key: 'title', val: 'Child title' }] })
    const after = manager.getListSnapshot().items
    expect(after.map(item => [item.sessionId, item.depth, item.title])).toEqual([
      [other, 0, undefined],
      [parent, 0, undefined],
      [child, 1, 'Child title'],
    ])
    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
    expect(after[2]?.projectionValues?.title).toBe('Child title')

    manager.handleSessionStatus(other, true)
    expect(manager.getListSnapshot().items.map(item => [item.sessionId, item.running, item.title])).toEqual([
      [other, true, undefined],
      [parent, false, undefined],
      [child, false, 'Child title'],
    ])
    await manager.dispose()
  })
})

describe('SessionManager reconnect', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const failure = (): RemoteResult<{ items: readonly SessionSummary[] }> => ({
    ok: false,
    // SAFETY: the manager reads only `ok` and stores the failure value opaquely.
    error: { code: 'transport/unavailable', message: 'Failed to fetch' } as never,
  })

  it('keeps list-row values until a new baseline lands and retries a failed pull', async () => {
    vi.useFakeTimers()
    const { manager, pulls } = createManager()
    const id = SessionId('session-titled')
    const first = manager.refreshList()
    pulls[0]?.resolve(
      listResult([
        summary(id, {
          projections: { kind: 'cached', asOfSeq: 4, values: { title: 'Fix the build' } },
        }),
      ]),
    )
    await first
    manager.handleControlFrame({ type: 'projection', sessionId: id, seq: 5, changes: [{ key: 'promptedTurnCount', val: 2 }] })
    expect(manager.getListSnapshot().items[0]?.title).toBe('Fix the build')

    manager.handleConnected()
    expect(manager.getListSnapshot().items[0]?.title).toBe('Fix the build')
    expect(manager.projectionValues(id)).toEqual(expect.objectContaining({ promptedTurnCount: 2 }))
    // The selector pull and the older-Host fallback both fail.
    pulls[1]?.resolve(failure())
    await vi.waitFor(() => {
      expect(pulls).toHaveLength(3)
    })
    pulls[2]?.resolve(failure())
    await vi.waitFor(() => {
      expect(manager.getListSnapshot().state).toBe('error')
    })
    expect(manager.getListSnapshot().items[0]?.title).toBe('Fix the build')

    await vi.advanceTimersByTimeAsync(1_000)
    expect(pulls).toHaveLength(4)
    pulls[3]?.resolve(
      listResult([
        summary(id, {
          projections: { kind: 'cached', asOfSeq: 5, values: { title: 'Fix the build, then land' } },
        }),
      ]),
    )
    await vi.waitFor(() => {
      expect(manager.getListSnapshot().state).toBe('idle')
    })
    expect(manager.getListSnapshot().items[0]?.title).toBe('Fix the build, then land')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(pulls).toHaveLength(4)
    await manager.dispose()
  })

  it('stops retrying once disposed', async () => {
    vi.useFakeTimers()
    const { manager, pulls } = createManager()
    void manager.refreshList()
    pulls[0]?.resolve(failure())
    await vi.waitFor(() => {
      expect(pulls).toHaveLength(2)
    })
    pulls[1]?.resolve(failure())
    await vi.waitFor(() => {
      expect(manager.getListSnapshot().state).toBe('error')
    })
    await manager.dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(pulls).toHaveLength(2)
  })
})
