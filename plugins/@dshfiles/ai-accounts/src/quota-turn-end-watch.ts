import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { FailureRecoveryModel } from './failure-recovery.js'
import { QuotaFailureDiagnostics } from './quota-failure-diagnostics.js'
import type { QuotaFailureLog } from './quota-failure-log.js'

/** Turns in flight whose start time is remembered; one per live Session, bounded against a leak. */
const MAX_TRACKED_TURNS = 500
/** Without a remembered turn start (a Host restart mid-turn), a failed request this recent still counts as seen. */
const UNKNOWN_START_WINDOW_MS = 15 * 60_000

type TurnEnd = Extract<SessionEvent, { readonly type: 'turn/end' }>

/**
 * Last-resort detection: a turn that ends on a quota-like error ai-accounts never saw as a failed request (a provider
 * whose failure bypasses `agent/request-error`, a path that stops the turn before routing) would otherwise leave no
 * trace at all. Each such turn end is logged and stored as `turn-end-unseen`, so "not detected" is visible instead of
 * silent. Turns whose failure ai-accounts did see are already in the failure log and are skipped.
 */
export const watchUnseenQuotaTurnEnds = (ctx: Context, log: Pick<QuotaFailureLog, 'append' | 'lastFailedRequestAt'>): (() => void) => {
  const turnStarts = new Map<string, number>()

  const onTurnEnd = (sessionId: string, event: TurnEnd): void => {
    const startedAt = turnStarts.get(sessionId)
    turnStarts.delete(sessionId)
    const reason = event.data.reason
    if (reason.kind !== 'error') return
    const failure = reason.error
    const kind = FailureRecoveryModel.classifyFailure(failure)
    if (kind !== 'exhausted' && kind !== 'rateLimit') return
    const seenAt = log.lastFailedRequestAt(sessionId)
    if (seenAt !== undefined && seenAt >= (startedAt ?? event.time - UNKNOWN_START_WINDOW_MS)) return
    const message = QuotaFailureDiagnostics.redact(failure.message)
    ctx.logger.warn(
      `ai-accounts: quota-like turn end not seen by ai-accounts session=${sessionId} kind=${kind} code=${failure.code} recovery=none:request-error-hook-not-reached message=${JSON.stringify(message)}`,
    )
    void log.append({
      sessionId,
      event: 'turn-end-unseen',
      decision: 'not-seen-by-ai-accounts',
      kind,
      recovery: 'none:request-error-hook-not-reached',
      code: failure.status === undefined ? failure.code : `${failure.code}:${String(failure.status)}`,
      trigger: startedAt === undefined ? 'turn-end:start-unknown' : 'turn-end',
      message,
    })
  }

  return ctx.on('session/event', (session, event) => {
    const sessionId = String(session.id)
    if (event.type === 'turn/start') {
      turnStarts.delete(sessionId)
      turnStarts.set(sessionId, event.time)
      if (turnStarts.size > MAX_TRACKED_TURNS) {
        const oldest = turnStarts.keys().next().value
        if (oldest !== undefined) turnStarts.delete(oldest)
      }
      return
    }
    if (event.type === 'turn/end') onTurnEnd(sessionId, event)
  })
}
