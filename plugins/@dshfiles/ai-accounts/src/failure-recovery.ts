import { isContextWindowExceededError, isQuotaExceededError, type LlmCallConfig, type LlmFailure, type Message } from '@deepseek-ai/dsh-llm'
import type { ModelSelection } from '@deepseek-ai/dsh-api-session-controller'
import type { AccountPoolView } from './account-pool.js'
import { decideRecovery, NO_PROGRESS, type FailureKind, type RecoveryPolicy, type RecoveryProgress, type RecoveryStep } from './failure-policy.js'
import { declaredResetWaitMs, MAX_RESET_WAIT_MS } from './reset-hint.js'
import { StalledStream } from './stalled-stream.js'

const EXHAUSTED_CODES: ReadonlySet<string> = new Set([
  'QUOTA',
  'ACCOUNT_QUOTA',
  'QUOTA_EXCEEDED',
  'ACCOUNT_QUOTA_EXCEEDED',
  'INSUFFICIENT_QUOTA',
  'USAGE_LIMIT_REACHED',
])
const RATE_LIMIT_CODES: ReadonlySet<string> = new Set(['RATE_LIMIT', 'RATE_LIMIT_EXCEEDED'])
const AUTH_CODES: ReadonlySet<string> = new Set(['AUTH', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'ACCOUNT_SIGNED_OUT', 'ACCOUNT_SIGN_IN_REQUIRED'])
const TRANSPORT_CODES: ReadonlySet<string> = new Set(['TRANSPORT', 'TIMEOUT', 'OVERLOADED', 'LLM_STREAM_IDLE_TIMEOUT', 'SERVER', 'STREAM_CLOSED'])
/** Consecutive transport failures on one account before it cools like a rate-limited one. */
const TRANSPORT_FAILURE_LIMIT = 3
const OPENAI_RETRY_HINT = /An error occurred while processing your request\.\s+You can retry your request\b/i
/**
 * A provider at capacity, reported in the stream instead of a 5xx status, so the adapter codes it `PI_AI_ERROR`:
 * Codex's "Our servers are currently overloaded" and `server_is_overloaded`, Anthropic's `overloaded_error`.
 */
const OVERLOADED_TEXT = /\bservers? (?:is|are) (?:currently )?overloaded\b|\bserver_is_overloaded\b|\boverloaded_error\b/i
const OVERSIZED_TEXT = /\b(?:request|payload|body)(?: entity)? (?:is )?too large\b/i
/**
 * Spent-plan wording that carries no `usage limit exceeded` phrase to match, e.g.
 * ChatGPT's "You have hit your ChatGPT usage limit (plus plan). Try again in ~151 min.",
 * Claude's "You've hit your limit · resets 3:00 PM" or its plan window
 * "You've hit your 5-hour limit · resets 9:50pm (Europe/Paris)". `isQuotaExceededError` needs the
 * limit word followed by exceeded/exhausted/reached; recognize Anthropic's explicit
 * monthly-spend wording separately because it says the spend limit would be exceeded.
 * "Rate limit" stays out: a rate limit is retried, not a spent plan.
 */
const SPENT_PLAN_HINT =
  /\byou(?:'ve|’ve| have)\s+(?:hit|reached)\s+(?:your|the)\s+(?:(?:\w+\s+){0,2}(?:usage|weekly|daily|monthly|session|plan|message|spend|cost|credit|token|quota|\d+[- ]?(?:hours?|h|days?|d|weeks?))\s+)?limits?\b/i

/** `undefined` for failures this plugin leaves alone (image offload, empty responses, cancellations…). */
const classifyFailure = (failure: Pick<LlmFailure, 'code' | 'message' | 'status'>): FailureKind | undefined => {
  if (
    failure.code === 'CONTEXT_WINDOW_EXCEEDED' ||
    failure.status === 413 ||
    OVERSIZED_TEXT.test(failure.message) ||
    isContextWindowExceededError(failure.message)
  ) {
    return 'oversized'
  }
  if (
    EXHAUSTED_CODES.has(failure.code) ||
    isQuotaExceededError(`${failure.code} ${failure.message}`) ||
    SPENT_PLAN_HINT.test(failure.message) ||
    (failure.status === 429 && /\bmonthly spend limit\b/i.test(failure.message))
  ) {
    return 'exhausted'
  }
  if (RATE_LIMIT_CODES.has(failure.code) || failure.status === 429) return 'rateLimit'
  if (AUTH_CODES.has(failure.code) || failure.status === 401 || failure.status === 403) return 'auth'
  if (
    TRANSPORT_CODES.has(failure.code) ||
    (failure.status !== undefined && failure.status >= 500) ||
    (failure.code === 'PI_AI_ERROR' && (OPENAI_RETRY_HINT.test(failure.message) || OVERLOADED_TEXT.test(failure.message)))
  ) {
    return 'transport'
  }
  return undefined
}

export type RecoveryAction =
  | { readonly kind: 'pass' }
  | {
      readonly kind: 'retry'
      readonly step: Exclude<RecoveryStep, { kind: 'give-up' }>
      readonly failureKind: FailureKind
      /** The account that failed (after any earlier fail-over), not the route the conversation chose. */
      readonly account: string
      readonly attempt: number
      readonly plannedAttempts: number
      readonly retryId: string
    }
  | { readonly kind: 'give-up'; readonly then: 'fail' | 'dsh'; readonly failureKind: FailureKind; readonly account: string }

/**
 * What to persist when a turn gives up: how it restarts, or `undefined` when
 * DSH itself still rescued the step. A give-up already means the ladder ran out
 * — fail-over is only skipped when no other account could take the request — so
 * a spent plan ends the turn whether or not fail-over is switched on.
 */
const quotaRecoveryFor = (input: {
  readonly failureKind: FailureKind
  readonly rescued: boolean
  readonly autoRetryDefault: boolean
}): { readonly autoRetry: boolean } | undefined => {
  if (input.rescued) return undefined
  if (input.failureKind === 'rateLimit') return { autoRetry: true }
  if (input.failureKind === 'exhausted') return { autoRetry: input.autoRetryDefault }
  return undefined
}

/**
 * The model selection a recovery step moves the Session to, so the picker names
 * the account now serving the conversation. Only a fail-over changes account;
 * retries, waits, Luna Reserve and shrinks keep the route the user chose.
 */
const selectionAfter = (input: {
  readonly action: RecoveryAction
  readonly config: Pick<LlmCallConfig, 'model' | 'reasoningEffort'> | undefined
}): ModelSelection | undefined => {
  if (input.action.kind !== 'retry' || input.action.step.kind !== 'failover' || input.config === undefined) return undefined
  const provider = input.action.step.to
  if (input.config.reasoningEffort === undefined) return { provider, model: input.config.model }
  return { provider, model: input.config.model, reasoningEffort: input.config.reasoningEffort }
}

/**
 * One DSH retry chain: the `retryId` and attempt numbering of one failure kind
 * under one request-header provider. DSH validates a stored log chain by chain —
 * keyed by turn, step, provider and policy key — so continuing a chain after a
 * fail-over opened a request on another provider, or sharing a chain across
 * failure kinds, makes the whole log unreadable and fails every session-content search.
 */
interface RetryChain {
  readonly retryId: string
  attempts: number
}

interface StepState {
  readonly turn: number
  readonly step: number
  shrink: boolean
  /** The policy allowance spent per failure kind, shared across providers so a fail-over never resets it. */
  readonly progress: Map<FailureKind, RecoveryProgress>
  /** Keyed by {@link retryChainKey}. */
  readonly chains: Map<string, RetryChain>
}

const retryChainKey = (failureKind: FailureKind, provider: string): string => JSON.stringify([failureKind, provider])

/**
 * Applies the policy against the live pool: which account actually served a
 * conversation, who is cooling, and where a fail-over goes. One state per
 * conversation, reset whenever a new step fails.
 */
const createFailureRecovery = (deps: {
  readonly pool: Pick<AccountPoolView, 'isHealthy' | 'noteDeclaredReset' | 'noteRateLimited' | 'bindRoute' | 'routeFor' | 'unbind'>
  readonly isAccountRoute: (provider: string) => boolean
  readonly readPolicy: () => RecoveryPolicy
  /** Ordered, compatible, visible accounts that could take over from `from` for `model`; health is checked here. */
  readonly failoverCandidates: (input: { readonly from: string; readonly model: string | undefined }) => readonly string[]
  readonly lunaReserve: { readonly available: (accountId: string) => boolean; readonly engage: (accountId: string) => void }
  /**
   * A conversation's model fallback chain. `candidates` answers the ordered, available route keys after the failing
   * route, or `undefined` when the conversation walks compatible accounts instead; `bind` puts the chosen route on.
   */
  readonly chain?: {
    readonly candidates: (input: {
      readonly conversationKey: string
      readonly current: { readonly provider: string; readonly model: string | undefined }
      readonly now: number
      readonly stalled: boolean
    }) => readonly string[] | undefined
    readonly bind: (input: { readonly conversationKey: string; readonly to: string }) => void
  }
  readonly newRetryId: () => string
}) => {
  const steps = new Map<string, StepState>()
  /** Account → consecutive transport failures, so an account that keeps dropping connections cools down. */
  const transportFailures = new Map<string, number>()

  /** Cool until the reset the failure text declares, or for the configured cooldown when it names none. */
  const cool = (account: string, failure: Pick<LlmFailure, 'message' | 'providerRetryAfterMs'>, now: number): void => {
    const declared = declaredResetWaitMs(failure.message, now)
    const retryAfter = failure.providerRetryAfterMs
    const monthlySpendLimit = /\bmonthly spend limit\b/i.test(failure.message)
    const wait = Math.max(
      declared ?? 0,
      retryAfter !== undefined && Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 0,
      monthlySpendLimit ? MAX_RESET_WAIT_MS : 0,
    )
    if (wait > 0) {
      deps.pool.noteDeclaredReset(account, Math.min(wait, MAX_RESET_WAIT_MS), now)
      return
    }
    deps.pool.noteRateLimited(account, undefined, now)
  }

  const stateFor = (conversationKey: string, turn: number, step: number): StepState => {
    const existing = steps.get(conversationKey)
    if (existing !== undefined && existing.turn === turn && existing.step === step) return existing
    const fresh: StepState = { turn, step, shrink: false, progress: new Map(), chains: new Map() }
    steps.set(conversationKey, fresh)
    return fresh
  }

  const chainFor = (input: { readonly state: StepState; readonly failureKind: FailureKind; readonly provider: string }): RetryChain => {
    const key = retryChainKey(input.failureKind, input.provider)
    const existing = input.state.chains.get(key)
    if (existing !== undefined) return existing
    const chain: RetryChain = { retryId: deps.newRetryId(), attempts: 0 }
    input.state.chains.set(key, chain)
    return chain
  }

  return {
    routeFor: (conversationKey: string | undefined, provider: string, now = Date.now()): string => deps.pool.routeFor(conversationKey, provider, now),

    /** Whether this step's remaining attempts go out without re-sent images. */
    shrinkActive: (conversationKey: string, turn: number, step: number): boolean => {
      const state = steps.get(conversationKey)
      return state !== undefined && state.turn === turn && state.step === step && state.shrink
    },

    recover: (input: {
      readonly conversationKey: string
      readonly turn: number
      readonly step: number
      readonly provider: string
      /** The provider of the open request header the `llm/retry` row names; `provider` when omitted. */
      readonly requestProvider?: string
      readonly routedAccountId?: string
      readonly model: string | undefined
      readonly failure: LlmFailure
      /** Whether the request still re-sends an image the model has already answered. */
      readonly canShrink: boolean
      readonly now?: number
    }): RecoveryAction => {
      const now = input.now ?? Date.now()
      const failureKind = classifyFailure(input.failure)
      if (failureKind === undefined) return { kind: 'pass' }
      const account = input.routedAccountId ?? deps.pool.routeFor(input.conversationKey, input.provider, now)
      if (failureKind === 'transport') {
        const consecutive = (transportFailures.get(account) ?? 0) + 1
        if (consecutive >= TRANSPORT_FAILURE_LIMIT) {
          deps.pool.noteRateLimited(account, undefined, now)
          transportFailures.delete(account)
        } else {
          transportFailures.set(account, consecutive)
        }
      } else {
        transportFailures.delete(account)
      }
      // Asked after cooling an account, so a chain never proposes the account that just failed.
      const chainCandidates = deps.chain?.candidates({
        conversationKey: input.conversationKey,
        current: { provider: input.provider, model: input.model },
        now,
        stalled: StalledStream.silentMs(input.failure) !== undefined,
      })
      if (!deps.isAccountRoute(input.provider) && chainCandidates === undefined) return { kind: 'pass' }
      const policy = deps.readPolicy()[failureKind]
      const state = stateFor(input.conversationKey, input.turn, input.step)
      const candidates = !policy.failover
        ? []
        : (chainCandidates ?? deps.failoverCandidates({ from: account, model: input.model }).filter(id => id !== account && deps.pool.isHealthy(id, now)))
      const decision = decideRecovery({
        policy,
        progress: state.progress.get(failureKind) ?? NO_PROGRESS,
        retryAfterMs: input.failure.providerRetryAfterMs,
        lunaReserveAvailable: policy.lunaReserve && deps.lunaReserve.available(account),
        failoverTo: candidates[0],
        canShrink: input.canShrink,
      })
      state.progress.set(failureKind, decision.progress)
      const step = decision.step

      if (step.kind === 'give-up') {
        if (failureKind === 'rateLimit' || failureKind === 'exhausted') cool(account, input.failure, now)
        return { kind: 'give-up', then: step.then, failureKind, account }
      }
      if (step.kind === 'luna-reserve') deps.lunaReserve.engage(account)
      if (step.kind === 'failover') {
        if (failureKind === 'rateLimit' || failureKind === 'exhausted') cool(account, input.failure, now)
        else deps.pool.noteRateLimited(account, input.failure.providerRetryAfterMs, now)
        if (chainCandidates === undefined) deps.pool.bindRoute(input.conversationKey, input.provider, step.to, account)
        else deps.chain?.bind({ conversationKey: input.conversationKey, to: step.to })
      }
      if (step.kind === 'shrink') state.shrink = true
      const chain = chainFor({ state, failureKind, provider: input.requestProvider ?? input.provider })
      chain.attempts += 1
      const plannedAttempts =
        policy.retries + (policy.lunaReserve ? 1 : 0) + candidates.length * (policy.retries + 1) + (policy.waitSeconds > 0 ? 1 : 0) + (policy.shrink ? 1 : 0)
      return {
        kind: 'retry',
        step,
        failureKind,
        account,
        attempt: chain.attempts,
        plannedAttempts: Math.max(plannedAttempts, chain.attempts),
        retryId: chain.retryId,
      }
    },

    /** A served reply ends the account's transport-failure streak, so scattered timeouts never add up to a cooldown. */
    noteServed: (accountId: string): void => {
      transportFailures.delete(accountId)
    },

    forget: (conversationKey: string): void => {
      steps.delete(conversationKey)
      deps.pool.unbind(conversationKey)
    },
  }
}

export type FailureRecovery = ReturnType<typeof createFailureRecovery>

/**
 * Offload every image sent before the latest assistant answer, so the request
 * carries a file placeholder (name and read-only path) instead of the bytes.
 * The newest input keeps its images; the session log is untouched. Returns the
 * same array when nothing was re-sent.
 */
const offloadResentImages = (messages: readonly Message[]): readonly Message[] => {
  const lastAnswer = messages.findLastIndex(message => message.role === 'assistant')
  let changed = false
  const next = messages.map((message, index) => {
    if (index >= lastAnswer || !message.content.some(block => block.type === 'image' && block.offloaded !== true)) return message
    changed = true
    return {
      ...message,
      content: message.content.map(block => (block.type === 'image' && block.offloaded !== true ? { ...block, offloaded: true as const } : block)),
    }
  })
  return changed ? next : messages
}

export class FailureRecoveryModel {
  static readonly classifyFailure = classifyFailure
  static readonly quotaRecoveryFor = quotaRecoveryFor
  static readonly selectionAfter = selectionAfter
  static readonly create = createFailureRecovery
  static readonly offloadResentImages = offloadResentImages
}
