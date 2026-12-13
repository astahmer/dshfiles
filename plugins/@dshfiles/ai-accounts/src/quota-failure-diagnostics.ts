import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import type { FailureKind } from './failure-policy.js'

/**
 * One redacted line per failed request that tells, after the fact, why a thread that stopped on a spent plan did or
 * did not get a quota recovery: how the failure was classified, what the recovery ladder decided and whether a
 * recovery was recorded. The Session log keeps the provider text but not these decisions, and the Host traces may be
 * empty, so the line goes to the Host logger and the same fields annotate the `ai-accounts request error` span.
 *
 * Redaction keeps what diagnoses a classifier miss (code, status, the wording) and drops what identifies a person or
 * a credential: e-mail addresses, bearer and prefixed keys, URL paths and queries, long hex ids (a short prefix stays
 * so one account's lines still correlate) and other long opaque tokens.
 */
const MAX_EXCERPT_CHARS = 200

const REDACTIONS: ReadonlyArray<readonly [RegExp, string | ((...match: string[]) => string)]> = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>'],
  [/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '<credential>'],
  [/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xox[abpr])[-_][A-Za-z0-9_-]{8,}/g, '<credential>'],
  [/\bhttps?:\/\/([^\s/?#"'<>]+)[^\s"'<>]*/gi, (_url, host) => `https://${host ?? ''}/…`],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/([0-9a-f]{6})[0-9a-f]{18,}/gi, (_hex, prefix) => `<id:${prefix ?? ''}>`],
  [/[A-Za-z0-9+/=_-]{40,}/g, '<token>'],
]

/** The failure text with personal data and credentials masked, on one line and at most {@link MAX_EXCERPT_CHARS}. */
const redact = (text: string): string => {
  let masked = text
  for (const [pattern, replacement] of REDACTIONS) {
    masked = typeof replacement === 'string' ? masked.replace(pattern, replacement) : masked.replace(pattern, (...match: string[]) => replacement(...match))
  }
  masked = masked.replace(/\s+/g, ' ').trim()
  return masked.length <= MAX_EXCERPT_CHARS ? masked : `${masked.slice(0, MAX_EXCERPT_CHARS - 1)}…`
}

/** What ai-accounts did with one failed request, from the classifier to the stored recovery. */
type FailureDecision =
  /** No failure kind matched: DSH handles it and no recovery is recorded. A spent plan here is a classifier miss. */
  | { readonly kind: 'unclassified' }
  /** Classified, but the provider is neither an account route nor on a fallback chain: DSH handles it. */
  | { readonly kind: 'unrouted'; readonly failureKind: FailureKind }
  /** Policy says the step is over (no retry, no fail-over left). */
  | {
      readonly kind: 'give-up'
      readonly failureKind: FailureKind
      readonly then: 'fail' | 'dsh'
      /** DSH's own retry took the step over after the give-up. */
      readonly rescued: boolean
      /** `undefined` when no recovery was recorded. */
      readonly recovery: { readonly autoRetry: boolean } | undefined
    }
  /** The routed account refuses paid overage the user disallowed; a recovery is recorded before the step fails. */
  | { readonly kind: 'plan-blocked'; readonly autoRetry: boolean }

type DiagnosticValue = string | number | boolean

interface FailureDiagnostic {
  readonly line: string
  /** Span attributes under `ai_accounts.failure.*`. */
  readonly attributes: Readonly<Record<string, DiagnosticValue>>
  /** The same decision as one durable failure-log entry (fields already redacted). */
  readonly entry: {
    readonly sessionId: string
    readonly event: 'failed-request'
    readonly decision: string
    readonly kind: string
    readonly recovery: string
    readonly provider: string
    readonly account?: string
    readonly code: string
    readonly message: string
  }
}

const failureKindOf = (decision: FailureDecision): string => {
  if (decision.kind === 'unclassified') return 'unclassified'
  if (decision.kind === 'plan-blocked') return 'exhausted'
  return decision.failureKind
}

/** Why no recovery was recorded, or `recorded`; the one field to read first. */
const recoveryOutcome = (decision: FailureDecision): string => {
  switch (decision.kind) {
    case 'unclassified':
      return 'none:unclassified-failure'
    case 'unrouted':
      return 'none:provider-not-routed-by-ai-accounts'
    case 'plan-blocked':
      return 'recorded'
    case 'give-up':
      if (decision.recovery !== undefined) return 'recorded'
      if (decision.rescued) return 'none:dsh-retried-the-step'
      return `none:${decision.failureKind}-has-no-quota-recovery`
  }
}

const describe = (input: {
  readonly sessionId: string
  readonly provider: string
  /** The account that failed after any fail-over; `undefined` when routing never chose one. */
  readonly accountId: string | undefined
  readonly failure: Pick<LlmFailure, 'code' | 'message' | 'status'>
  readonly decision: FailureDecision
}): FailureDiagnostic => {
  const { decision, failure } = input
  const giveUp =
    decision.kind === 'give-up'
      ? {
          'ai_accounts.failure.then': decision.then,
          'ai_accounts.failure.rescued': decision.rescued,
          ...(decision.recovery !== undefined && { 'ai_accounts.failure.auto_retry': decision.recovery.autoRetry }),
        }
      : decision.kind === 'plan-blocked'
        ? { 'ai_accounts.failure.auto_retry': decision.autoRetry }
        : {}
  const attributes = {
    'ai_accounts.failure.session': input.sessionId,
    'ai_accounts.failure.provider': redact(input.provider),
    'ai_accounts.failure.account': input.accountId === undefined ? '-' : redact(input.accountId),
    'ai_accounts.failure.code': failure.code,
    'ai_accounts.failure.status': failure.status ?? 0,
    'ai_accounts.failure.kind': failureKindOf(decision),
    'ai_accounts.failure.decision': decision.kind,
    'ai_accounts.failure.recovery': recoveryOutcome(decision),
    'ai_accounts.failure.message': redact(failure.message),
    ...giveUp,
  } satisfies FailureDiagnostic['attributes']
  const fields = Object.entries(attributes)
    .filter(([key]) => key !== 'ai_accounts.failure.message')
    .map(([key, value]) => `${key.slice('ai_accounts.failure.'.length)}=${String(value)}`)
  const entry: FailureDiagnostic['entry'] = {
    sessionId: input.sessionId,
    event: 'failed-request',
    decision: decision.kind === 'give-up' ? `give-up:${decision.then}${decision.rescued ? ':rescued' : ''}` : decision.kind,
    kind: attributes['ai_accounts.failure.kind'],
    recovery: attributes['ai_accounts.failure.recovery'],
    provider: attributes['ai_accounts.failure.provider'],
    ...(input.accountId !== undefined && { account: attributes['ai_accounts.failure.account'] }),
    code: failure.status === undefined ? failure.code : `${failure.code}:${String(failure.status)}`,
    message: attributes['ai_accounts.failure.message'],
  }
  return { line: `ai-accounts: failed request ${fields.join(' ')} message=${JSON.stringify(attributes['ai_accounts.failure.message'])}`, attributes, entry }
}

/** What `recordFailure` did with a quota failure it was handed. */
type RecordOutcome =
  | { readonly kind: 'skipped-subagent' }
  | { readonly kind: 'capacity-full' }
  | {
      readonly kind: 'created' | 'reused'
      readonly continuationId: string
      readonly state: string
      readonly autoRetry: boolean
      /** `reset` when the account or the message named one, `backoff` otherwise. */
      readonly dueFrom: 'reset' | 'backoff'
      readonly dueAt: number | null
      readonly scheduled: boolean
    }

/** What retired a waiting recovery: the transition cause and the event that set it off. */
interface RetireOutcome {
  readonly continuationId: string
  readonly cause: 'newerWork' | 'dropped'
  readonly trigger: string
}

const retireLine = (sessionId: string, outcome: RetireOutcome): string =>
  `ai-accounts: quota recovery retired session=${sessionId} continuation=${outcome.continuationId} cause=${outcome.cause} trigger=${outcome.trigger}`

/** The framing header of an inbox message (`[SCHEDULE CHANGE]`, `[SCHEDULE REMINDER]`), never its content. */
const framingOf = (text: string | undefined): string | undefined => /^\[[A-Z][A-Z -]{0,40}\]/.exec(text ?? '')?.[0]

const recordLine = (sessionId: string, outcome: RecordOutcome): string => {
  if (outcome.kind === 'skipped-subagent') return `ai-accounts: quota recovery skipped session=${sessionId} reason=subagent-session`
  if (outcome.kind === 'capacity-full') return `ai-accounts: quota recovery skipped session=${sessionId} reason=capacity-full`
  const due = outcome.dueAt === null ? '-' : new Date(outcome.dueAt).toISOString()
  return `ai-accounts: quota recovery ${outcome.kind} session=${sessionId} continuation=${outcome.continuationId} state=${outcome.state} autoRetry=${String(outcome.autoRetry)} due=${due} dueFrom=${outcome.dueFrom} scheduled=${String(outcome.scheduled)}`
}

export class QuotaFailureDiagnostics {
  static readonly redact = redact
  static readonly describe = describe
  static readonly recordLine = recordLine
  static readonly retireLine = retireLine
  static readonly framingOf = framingOf
}

export type { FailureDecision, FailureDiagnostic, RecordOutcome, RetireOutcome }
