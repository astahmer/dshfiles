/**
 * Links a thread to the open pull request of its bookmark or branch when its turn ends (the setting is off by default).
 * The link itself is `@dshfiles/pull-requests`' link, so the thread view, the Land card and the watcher all see it.
 *
 * A pull request this plugin linked and the thread no longer links was unlinked by someone: it is remembered per thread
 * in plugin storage and never linked again.
 */
import { Clock, Duration, Effect, Option, Queue, Schema, Stream } from 'effect'

export type AutoLinkDecision = 'link' | 'already-linked' | 'dismissed'

export interface ThreadTurnEnd {
  readonly sessionId: string
  readonly cwd: string
}

export interface AutoLinkPorts {
  /** Whether the setting is on, read again for every burst. */
  readonly enabled: Effect.Effect<boolean>
  /** The open pull request URL of a folder's bookmark or branch, or null. */
  readonly branchPullRequest: (cwd: string) => Effect.Effect<string | null, unknown>
  /** The pull request URLs a thread links now. */
  readonly linked: (sessionId: string) => Effect.Effect<readonly string[], unknown>
  readonly link: (input: { readonly sessionId: string; readonly url: string; readonly cwd: string }) => Effect.Effect<void, unknown>
  /** The URLs this plugin linked to a thread before. */
  readonly remembered: (sessionId: string) => Effect.Effect<readonly string[], unknown>
  readonly remember: (sessionId: string, urls: readonly string[]) => Effect.Effect<void, unknown>
}

const turnEndSchema = Schema.Struct({
  type: Schema.Literal('turn/end'),
  data: Schema.Struct({ reason: Schema.Struct({ kind: Schema.String, reason: Schema.optional(Schema.Struct({ kind: Schema.String })) }) }),
})
const decodeTurnEnd = Schema.decodeUnknownOption(turnEndSchema)

/** A thread checked within this window is not checked again: turn ends are frequent, branches change rarely. */
const COOLDOWN = Duration.minutes(5)
const DEBOUNCE = Duration.seconds(5)
const MAX_TRACKED = 512

export class AutoLink {
  /** Whether to link `url` to a thread that links `linked` now and was auto-linked to `remembered` before. */
  static decide(input: { readonly url: string; readonly linked: readonly string[]; readonly remembered: readonly string[] }): AutoLinkDecision {
    if (input.linked.includes(input.url)) return 'already-linked'
    return input.remembered.includes(input.url) ? 'dismissed' : 'link'
  }

  /** A completed turn of a top-level thread with a folder; a turn the Host's shutdown disposed is not one. */
  static turnEndOf(input: {
    readonly sessionId: string
    readonly header: { readonly cwd?: string; readonly parentSession?: string; readonly origin?: string }
    readonly event: unknown
  }): ThreadTurnEnd | null {
    if (input.header.parentSession !== undefined || input.header.origin === 'subagent') return null
    const cwd = input.header.cwd
    if (cwd === undefined || cwd.length === 0) return null
    const ended = decodeTurnEnd(input.event)
    if (Option.isNone(ended)) return null
    const reason = ended.value.data.reason
    return reason.kind === 'aborted' && reason.reason?.kind === 'disposed' ? null : { sessionId: input.sessionId, cwd }
  }

  /** Check one thread: find its branch pull request and link it unless it is linked already or was unlinked. */
  static check = Effect.fn('pull request viewer auto-link')(function* (ports: AutoLinkPorts, turn: ThreadTurnEnd) {
    const url = yield* ports.branchPullRequest(turn.cwd)
    if (url === null) return 'none' as const
    const [linked, remembered] = yield* Effect.all([ports.linked(turn.sessionId), ports.remembered(turn.sessionId)])
    const decision = AutoLink.decide({ url, linked, remembered })
    yield* Effect.annotateCurrentSpan({ 'pull_request_viewer.auto_link.decision': decision })
    if (decision !== 'link') return decision
    yield* ports.link({ sessionId: turn.sessionId, url, cwd: turn.cwd })
    yield* ports.remember(turn.sessionId, [...remembered, url])
    return decision
  })

  /**
   * Turn ends, debounced and deduplicated per thread, each thread at most once per cooldown. A failed check is logged
   * and the next turn end tries again.
   */
  static worker = (input: { readonly ports: AutoLinkPorts; readonly turns: Stream.Stream<ThreadTurnEnd> }) =>
    Effect.gen(function* () {
      const pending = yield* Queue.unbounded<ThreadTurnEnd>()
      const lastChecked = new Map<string, number>()
      yield* input.turns.pipe(
        Stream.runForEach(turn => Queue.offer(pending, turn)),
        Effect.forkChild,
      )
      return yield* Effect.forever(
        Effect.gen(function* () {
          const first = yield* Queue.take(pending)
          yield* Effect.sleep(DEBOUNCE)
          const burst = [first, ...(yield* Queue.clear(pending))]
          if (!(yield* input.ports.enabled)) return
          const now = yield* Clock.currentTimeMillis
          const byThread = new Map(burst.map(turn => [turn.sessionId, turn]))
          const due = [...byThread.values()].filter(turn => now - (lastChecked.get(turn.sessionId) ?? 0) >= Duration.toMillis(COOLDOWN))
          for (const turn of due) {
            lastChecked.delete(turn.sessionId)
            lastChecked.set(turn.sessionId, now)
          }
          while (lastChecked.size > MAX_TRACKED) lastChecked.delete(lastChecked.keys().next().value ?? '')
          yield* Effect.forEach(
            due,
            turn =>
              AutoLink.check(input.ports, turn).pipe(
                Effect.catchCause(cause => Effect.logWarning('pull-request-viewer: auto-link check failed; the next turn end retries', cause)),
              ),
            { concurrency: 2, discard: true },
          )
        }),
      )
    })
}
