import { NodeFileSystem } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Layer } from 'effect'
import { TestClock } from 'effect/testing'
import type { AttentionFinishReason } from './attention-api.js'
import { ThreadAttention } from './attention-store.js'
import { FailedTurns } from './failed-turns.js'
import { FINISHED_TURN_SOURCE, FinishedTurnAttention } from './inbox-provider.js'
import { jsonStorageDomain } from './storage.test-support.js'

const THREAD = 'thread-f'

/** The two stores Done on a failure touches, over one fresh storage root. */
const withStores = <A, E>(body: Effect.Effect<A, E, ThreadAttention | FailedTurns>) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(10_000)
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({ prefix: 'inbox-done-' })
    return yield* body.pipe(Effect.provide(Layer.mergeAll(ThreadAttention.layer, FailedTurns.layer).pipe(Layer.provide(jsonStorageDomain(root)))))
  }).pipe(Effect.provide(NodeFileSystem.layer))

/** A finished turn as the session-events recorder writes it: the failed state first, then the unread record. */
const finish = (seq: number, time: number, reason: AttentionFinishReason) =>
  Effect.gen(function* () {
    yield* (yield* FailedTurns).record({ sessionId: THREAD, time, reason })
    yield* (yield* ThreadAttention).recordFinish({ sessionId: THREAD, seq, time, reason })
  })

/** The failure item the Inbox shows now, as it comes back with Done. */
const shownFailure = Effect.gen(function* () {
  const [draft] = FinishedTurnAttention.failedDraftsOf(yield* (yield* FailedTurns).list)
  if (draft === undefined) throw new Error('no failure item')
  const failure = FinishedTurnAttention.failureOfItem({ source: FINISHED_TURN_SOURCE, dedupeKey: draft.dedupeKey, subject: { kind: 'session', id: THREAD } })
  if (failure === undefined) throw new Error('the failure item names no failure')
  return failure
})

const state = Effect.gen(function* () {
  const failed = yield* (yield* FailedTurns).list
  const unread = (yield* (yield* ThreadAttention).snapshot).sessions
  return { failedAt: failed.map(turn => turn.failedAt), unreadAt: unread.map(view => view.finishedAt) }
})

/** The thread's unread records: whether each still carries a finished turn, and whether the user marked it by hand. */
const manualMarks = Effect.gen(function* () {
  const unread = (yield* (yield* ThreadAttention).snapshot).sessions
  return unread.map(view => ({ finishedAt: view.finishedAt, manuallyUnread: view.manuallyUnread }))
})

describe('Done on a failure item', () => {
  it.effect('clears that failure and its unread record', () =>
    withStores(
      Effect.gen(function* () {
        yield* finish(5, 1_000, 'error')
        expect(yield* FinishedTurnAttention.acknowledgeFailure(yield* shownFailure)).toBe(true)
        expect(yield* state).toEqual({ failedAt: [], unreadAt: [] })
      }),
    ),
  )

  it.effect('keeps a failure that arrived after the item was shown, with its unread record', () =>
    withStores(
      Effect.gen(function* () {
        yield* finish(5, 1_000, 'error')
        const shown = yield* shownFailure
        // Failure B lands before the Inbox reconciles; the user then marks the stale item A Done.
        yield* finish(9, 2_000, 'max-tokens')
        expect(yield* FinishedTurnAttention.acknowledgeFailure(shown)).toBe(false)
        expect(yield* state).toEqual({ failedAt: [2_000], unreadAt: [2_000] })
      }),
    ),
  )

  it.effect('keeps the unread record of a turn that finished after the item was shown', () =>
    withStores(
      Effect.gen(function* () {
        yield* finish(5, 1_000, 'error')
        const shown = yield* shownFailure
        yield* finish(9, 2_000, 'completed')
        expect(yield* FinishedTurnAttention.acknowledgeFailure(shown)).toBe(false)
        expect(yield* state).toEqual({ failedAt: [], unreadAt: [2_000] })
      }),
    ),
  )

  it.effect('keeps an unread mark made by hand after the failed thread was opened', () =>
    withStores(
      Effect.gen(function* () {
        yield* finish(5, 1_000, 'error')
        const shown = yield* shownFailure
        const attention = yield* ThreadAttention
        // Opening the thread reads its finish; the failure stays in Needs you. The user then marks it unread by hand.
        const [opened] = (yield* attention.snapshot).sessions
        yield* attention.clearUnread({ sessionId: THREAD, version: opened?.version ?? 0 })
        yield* attention.markUnread({ sessionId: THREAD })
        expect(yield* FinishedTurnAttention.acknowledgeFailure(shown)).toBe(true)
        expect((yield* state).failedAt).toEqual([])
        expect(yield* manualMarks).toEqual([{ finishedAt: null, manuallyUnread: true }])
      }),
    ),
  )

  it.effect('keeps an unread mark made by hand over the failure, dropping only its finished turn', () =>
    withStores(
      Effect.gen(function* () {
        yield* finish(5, 1_000, 'error')
        const shown = yield* shownFailure
        yield* (yield* ThreadAttention).markUnread({ sessionId: THREAD })
        expect(yield* FinishedTurnAttention.acknowledgeFailure(shown)).toBe(true)
        expect((yield* state).failedAt).toEqual([])
        expect(yield* manualMarks).toEqual([{ finishedAt: null, manuallyUnread: true }])
      }),
    ),
  )
})
