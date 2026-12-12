import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { toStorageSchema } from '@dshfiles/dshx/host'
import * as Schema from 'effect/Schema'
import { QuotaFailureDiagnostics } from './quota-failure-diagnostics.js'
import { quotaFailureLogEntrySchema, type QuotaFailureLogEntry, type QuotaFailureLogInput } from './quota-failure-log-model.js'

/**
 * A durable, bounded journal of every quota-recovery decision: each failed request ai-accounts saw, each recovery it
 * stored, skipped or retired (and what retired it), and each turn that ended on a quota-like error ai-accounts never
 * saw. The Host logger keeps these lines only in memory and the trace store may not export logs, so after a restart
 * "why did this thread not resume?" had no answer. Entries carry identities, classifications and the redacted failure
 * wording only; the newest {@link MAX_ENTRIES} within {@link RETENTION_MS} are kept.
 */
const MAX_ENTRIES = 300
const RETENTION_MS = 14 * 24 * 60 * 60_000

export type { QuotaFailureLogEntry, QuotaFailureLogInput }

const quotaFailureLogDomain = defineDomain({
  name: 'dshfiles_ai_accounts_failure_log',
  version: 1,
  layout: 'single',
  invalidRecords: 'backup-and-skip',
  tables: {
    entries: { valueSchema: toStorageSchema(quotaFailureLogEntrySchema), __key: 'entryId' },
  },
})

const facilityOf = (ctx: Context) => ctx.get('storageDomain')
type Facility = NonNullable<ReturnType<typeof facilityOf>>
const openDomain = (facility: Facility) => facility.open(quotaFailureLogDomain)

const redactOptional = (value: string | undefined): string | undefined => (value === undefined ? undefined : QuotaFailureDiagnostics.redact(value))

/** Clips every free-text field to its bound and redacts provider/account/message, so a caller cannot store more. */
const sanitize = (input: QuotaFailureLogInput, now: number): QuotaFailureLogEntry => {
  const clip = (value: string | undefined, maximum: number) => (value === undefined ? undefined : value.length <= maximum ? value : `${value.slice(0, maximum - 1)}…`)
  const entry: QuotaFailureLogEntry = {
    at: now,
    sessionId: clip(input.sessionId.trim(), 256) || '-',
    event: input.event,
    decision: clip(input.decision, 64) ?? '',
    kind: clip(input.kind, 32),
    recovery: clip(input.recovery, 96),
    continuationId: clip(input.continuationId, 64),
    provider: clip(redactOptional(input.provider), 200),
    account: clip(redactOptional(input.account), 200),
    code: clip(input.code, 64),
    trigger: clip(input.trigger, 96),
    message: clip(redactOptional(input.message), 240),
  }
  return Schema.decodeUnknownSync(quotaFailureLogEntrySchema)(entry)
}

export interface QuotaFailureLog {
  /** Stores one entry; never throws (a storage failure is logged and dropped). */
  append(input: QuotaFailureLogInput): Promise<void>
  /** When this Session last had a failed request recorded, from memory; `undefined` when none since the Host started. */
  lastFailedRequestAt(sessionId: string): number | undefined
  /** Newest first, optionally for one Session. */
  list(input?: { readonly sessionId?: string | undefined; readonly limit?: number | undefined }): Promise<readonly QuotaFailureLogEntry[]>
  close(): Promise<void>
}

export const createQuotaFailureLog = (ctx: Context, options: { readonly now?: () => number } = {}): QuotaFailureLog => {
  const now = options.now ?? Date.now
  const lastFailed = new Map<string, number>()
  let opening: ReturnType<typeof openDomain> | undefined
  let chain: Promise<void> = Promise.resolve()

  const domain = () => {
    if (opening !== undefined) return opening
    const facility = facilityOf(ctx)
    if (facility === undefined) return undefined
    const started = openDomain(facility)
    opening = started
    started.catch(() => {
      if (opening === started) opening = undefined
    })
    return started
  }

  const write = async (entry: QuotaFailureLogEntry): Promise<void> => {
    const open = domain()
    if (open === undefined) return
    const entries = (await open).table('entries')
    await entries.put(`${String(entry.at).padStart(16, '0')}-${randomUUID()}`, entry)
    if (entries.size <= MAX_ENTRIES && ![...entries.entries()].some(([, stored]) => stored.at < entry.at - RETENTION_MS)) return
    const sorted = [...entries.entries()].sort((left, right) => left[1].at - right[1].at)
    const excess = sorted.length - MAX_ENTRIES
    for (const [index, [entryId, stored]] of sorted.entries()) {
      if (index < excess || stored.at < entry.at - RETENTION_MS) await entries.delete(entryId)
    }
  }

  const append = (input: QuotaFailureLogInput): Promise<void> => {
    const nowAtAppend = now()
    if (input.event === 'failed-request') lastFailed.set(input.sessionId, nowAtAppend)
    if (lastFailed.size > MAX_ENTRIES) {
      const oldest = lastFailed.keys().next().value
      if (oldest !== undefined) lastFailed.delete(oldest)
    }
    const next = chain.then(async () => {
      try {
        await write(sanitize(input, nowAtAppend))
      } catch (error) {
        ctx.logger.warn(`ai-accounts: quota failure log could not store an entry: ${String(error)}`)
      }
    })
    chain = next
    return next
  }

  const list: QuotaFailureLog['list'] = async (input = {}) => {
    await chain
    const open = domain()
    if (open === undefined) return []
    const limit = Math.max(1, Math.min(MAX_ENTRIES, input.limit ?? 50))
    return [...(await open).table('entries').entries()]
      .map(([, entry]) => entry)
      .filter(entry => input.sessionId === undefined || entry.sessionId === input.sessionId)
      .sort((left, right) => right.at - left.at)
      .slice(0, limit)
  }

  const close = async (): Promise<void> => {
    await chain
    // Forgetting the domain before it finishes closing makes a later append open a fresh one instead of the closing one.
    const closed = opening?.then(
      opened => opened.close(),
      () => undefined,
    )
    opening = undefined
    await closed
  }

  return { append, lastFailedRequestAt: sessionId => lastFailed.get(sessionId), list, close }
}

export const QuotaFailureLogLimits = { maxEntries: MAX_ENTRIES, retentionMs: RETENTION_MS } as const
