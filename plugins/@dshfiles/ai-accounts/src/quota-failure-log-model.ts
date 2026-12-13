import * as Schema from 'effect/Schema'
import { AiAccountsSchema } from './effect-schema.js'

const text = (maximum: number) => Schema.String.check(Schema.isMaxLength(maximum))
const at = Schema.Number.check(Schema.isFinite(), Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER))

export const QUOTA_FAILURE_LOG_EVENTS = ['failed-request', 'recovery-recorded', 'recovery-skipped', 'recovery-retired', 'turn-end-unseen'] as const
export type QuotaFailureLogEvent = (typeof QUOTA_FAILURE_LOG_EVENTS)[number]

/** One entry of the durable quota failure log; shared by the Host store and the `quotaFailureLog` API. */
export const quotaFailureLogEntrySchema = Schema.Struct({
  at,
  sessionId: AiAccountsSchema.trimmedName(256),
  /** Which step of the recovery pipeline wrote the entry. */
  event: Schema.Literals(QUOTA_FAILURE_LOG_EVENTS),
  /** What that step decided: the ladder decision, `created`/`reused`, the skip reason or the retiring cause. */
  decision: text(64),
  /** The failure classification, when one applies (`exhausted`, `rateLimit`, `unclassified`, …). */
  kind: Schema.optional(text(32)),
  /** `recorded`, or `none:<why>` when no recovery came out of the failure. */
  recovery: Schema.optional(text(96)),
  continuationId: Schema.optional(text(64)),
  provider: Schema.optional(text(200)),
  account: Schema.optional(text(200)),
  code: Schema.optional(text(64)),
  /** What set the decision off, e.g. the inbox message kind that retired a recovery; never message content. */
  trigger: Schema.optional(text(96)),
  /** The redacted failure wording. */
  message: Schema.optional(text(240)),
})

export type QuotaFailureLogEntry = typeof quotaFailureLogEntrySchema.Type
export type QuotaFailureLogInput = Omit<QuotaFailureLogEntry, 'at'>
