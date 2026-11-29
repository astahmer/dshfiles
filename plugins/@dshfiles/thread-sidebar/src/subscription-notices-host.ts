import { SessionId } from '@deepseek-ai/dsh-session/types'
import { Api, DshxPlugin, HostContext } from '@dshfiles/dshx/effect'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { Clock, Effect, Layer, Option, Stream } from 'effect'
import { AutoSettle } from './auto-settle-host.js'
import { SessionEvents } from './session-events.js'
import { SidebarHost } from './sidebar-host-promise.js'
import { ThreadHostCallFailed } from './sidebar-errors.js'
import { hostCall } from './subscription-host-promise.js'
import { SidebarSettings } from './sidebar-settings.js'
import {
  QUESTION_SWEEP_MS,
  SubscriptionNotices,
  makeSubscriptionNoticeTracker,
  type DeliveryOutcome,
  type SubscriptionNoticeDeps,
} from './subscription-notices.js'
import { threadSubscriptionsApi } from './subscriptions-api.js'
import { ThreadSubscriptions } from './subscriptions-store.js'

const errorCodeOf = (error: unknown): string =>
  error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'subscription-delivery-failed'

const catchDelivery = (error: unknown): DeliveryOutcome => ({
  delivered: false,
  code: errorCodeOf(error),
  detail: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
})

/** The live Host behind a notice: the Session list for archive and question state, the Session API for delivery. */
export const subscriptionNoticeHostLayer = Layer.effect(
  SubscriptionNotices,
  Effect.gen(function* () {
    const host = yield* HostContext
    const ctx = host.ctx
    const sessions = createHostApiClient(ctx, sessionsApi, host.packageId)
    const sidebar = yield* SidebarHost
    const settings = yield* SidebarSettings
    const deps: SubscriptionNoticeDeps = {
      stateOf: (sessionIds: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const archived = new Set(yield* sidebar.archivedSessionIds)
          const listed = yield* sidebar.sessions
          const bySessionId = new Map(listed.map(session => [session.sessionId, session] as const))
          const titles = yield* hostCall(signal =>
            ctx.sessionQuery.readTitleSnapshots(
              sessionIds.map(id => SessionId(id)),
              signal,
            ),
          )
          const bySession = new Map<string, string>()
          for (const result of titles) {
            if (result.status !== 'fulfilled' || result.value.title === undefined) continue
            bySession.set(result.sessionId, result.value.title.title)
          }
          return new Map(
            sessionIds.map(
              sessionId =>
                [
                  sessionId,
                  {
                    archived: archived.has(sessionId),
                    pendingQuestions: bySessionId.get(sessionId)?.pendingQuestions ?? 0,
                    running: bySessionId.get(sessionId)?.running === true,
                    title: bySession.get(sessionId),
                  },
                ] as const,
            ),
          )
        }).pipe(
          Effect.mapError(cause => (cause instanceof ThreadHostCallFailed ? cause : new ThreadHostCallFailed({ cause }))),
          Effect.withSpan('thread subscription target state'),
        ),
      // `wake: true` is the whole opt-in: only a subscription reaches this call, so nothing else starts a thread's turn.
      // A steer joins the running turn at its next step; one that finds the thread idle wakes it like a queued notice.
      deliver: input =>
        hostCall(() =>
          sessions.message({ sessionId: input.sessionId, text: input.text, target: input.mode === 'steer' ? 'next-step' : 'next-turn', wake: true }),
        ).pipe(
          Effect.as<DeliveryOutcome>({ delivered: true }),
          Effect.catch(error => Effect.succeed(catchDelivery(error))),
        ),
      messagesOf: sessionId =>
        hostCall(signal => sessions.messages({ sessionId, limit: 8 }, { signal })).pipe(
          Effect.map(page => page.entries.map(entry => ({ role: entry.role, text: entry.text, seq: entry.seq }))),
        ),
      landedSince: input =>
        sidebar.rebasedThreads.pipe(
          Effect.map(found =>
            Option.match(found, {
              onNone: () => false,
              onSome: threads =>
                threads.some(
                  thread =>
                    thread.sessionIds.includes(input.sessionId) &&
                    thread.unlanded.length === 0 &&
                    thread.rebasedAt !== undefined &&
                    (input.since === undefined || thread.rebasedAt >= input.since),
                ),
            }),
          ),
          Effect.catch(() => Effect.succeed(false)),
          Effect.withSpan('thread subscription landed check'),
        ),
      defaultLevel: settings.subscriptionNoticeLevel,
      deliveryMode: settings.subscriptionDelivery,
    }
    return SubscriptionNotices.of(deps)
  }),
)

/**
 * The watcher: one Session event stream, and for every turn end of a subscribed target one compact notice into the
 * subscriber, plus one for a question the target was left waiting on. Nothing else wakes a thread — no subscription,
 * no notice.
 */
export const subscriptionNoticer = Layer.effectDiscard(
  Effect.gen(function* () {
    const notices = yield* SubscriptionNotices
    const subscriptions = yield* ThreadSubscriptions
    const events = yield* (yield* SessionEvents).subscribe
    const tracker = yield* makeSubscriptionNoticeTracker({ notices, subscriptions })
    // A blocking question never ends its turn, so the turn end alone cannot report it: this sweep does.
    yield* Effect.forkScoped(Effect.forever(Effect.sleep(QUESTION_SWEEP_MS).pipe(Effect.andThen(tracker.announceParkedQuestions))))
    yield* DshxPlugin.worker(Stream.runForEach(events, tracker.observe))
    const autoSettle = yield* AutoSettle
    yield* DshxPlugin.worker(Stream.runForEach(autoSettle.settled, tracker.settled))
  }),
)

/** Every browser's thread menu re-reads at once, so a subscription made by an Agent shows without a reload. */
export const subscriptionChangeEvents = Layer.effectDiscard(
  Effect.gen(function* () {
    const subscriptions = yield* ThreadSubscriptions
    yield* subscriptions.changes.pipe(
      Stream.runForEach(() =>
        Clock.currentTimeMillis.pipe(
          Effect.flatMap(revision => Api.publish({ contract: threadSubscriptionsApi, event: 'changed', payload: { revision } })),
          Effect.catchTag('PublishEventError', error => Effect.logWarning('thread-sidebar: subscription change event refused', error.message)),
        ),
      ),
      DshxPlugin.detached,
      Effect.forkScoped,
    )
  }),
)
