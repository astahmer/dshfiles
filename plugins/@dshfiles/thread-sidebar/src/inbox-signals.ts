/**
 * The thread list's read of the inbox (plan `docs/ade-ux` §4.8): row emphasis is a projection of inbox state, never a
 * counter of its own. Every open inbox item whose subject is a thread (`kind: 'session'`) becomes that thread's signal;
 * the most urgent one wins (blocking, then failed, then ready). An inline verb on the row runs the item's provider verb
 * through the inbox's own `act`, so the row and the Inbox page always do the same thing.
 */
import {
  ATTENTION_LIST_LIMIT,
  ATTENTION_READ,
  attentionApi,
  remoteInputSource,
  REMOTE_INPUT_SOURCE_PREFIX,
  type AttentionItem,
  type AttentionProviderVerb,
} from '@dshfiles/activity-timeline/attention-api'
import { useApi, useResource } from '@dshfiles/dshx/client'
import { useCallback, useMemo } from 'react'
import { INLINE_VERBS, type InboxThreadSignal, type InlineVerb } from './thread-status.js'

const SEVERITY_RANK = { blocking: 3, failed: 2, ready: 1 } as const

/** The most urgent open item per thread. Info, done, snoozed, resolved and muted items never reach these views. */
const signalsOf = (
  items: readonly AttentionItem[],
  keyOf: (item: AttentionItem) => string | undefined = item => (item.subject.kind === 'session' ? item.subject.id : undefined),
): ReadonlyMap<string, InboxThreadSignal> => {
  const signals = new Map<string, InboxThreadSignal>()
  for (const item of items) {
    if (item.severity === 'info') continue
    if (item.resolvedAt !== null || item.doneAt !== null) continue
    const key = keyOf(item)
    if (key === undefined) continue
    const severity = item.severity
    const verb = INLINE_VERBS.find((candidate: InlineVerb) => item.verbs.includes(candidate))
    const next: InboxThreadSignal = {
      itemId: item.id,
      severity,
      reason: item.reason,
      verb,
      openedAt: item.openedAt,
      ...(item.detail !== null && { detail: item.detail }),
      ...(item.verbs.includes('Answer') && item.choices.length > 0 && { choices: item.choices }),
    }
    const current = signals.get(key)
    if (
      current === undefined ||
      SEVERITY_RANK[severity] > SEVERITY_RANK[current.severity] ||
      (SEVERITY_RANK[severity] === SEVERITY_RANK[current.severity] && next.openedAt > current.openedAt)
    ) {
      signals.set(key, next)
    }
  }
  return signals
}

const EMPTY: ReadonlyMap<string, InboxThreadSignal> = new Map()

const splitSignals = (items: readonly AttentionItem[], available: readonly string[] | undefined) => {
  const sources = new Set(available)
  const remote = signalsOf(items, item => {
    if (item.subject.kind !== 'remote-session' || item.source !== remoteInputSource(item.subject.runtimeId) || !sources.has(item.source)) return undefined
    return `${item.source}:${item.subject.id}`
  })
  return {
    signals:
      items.length === 0
        ? EMPTY
        : signalsOf(items, item => (item.subject.kind !== 'session' || item.source.startsWith(REMOTE_INPUT_SOURCE_PREFIX) ? undefined : item.subject.id)),
    remoteSignalFor: (runtimeId: string, sessionId: string) => {
      const source = remoteInputSource(runtimeId)
      return sources.has(source) ? (remote.get(`${source}:${sessionId}`) ?? null) : undefined
    },
  }
}

export interface InboxThreadSignals {
  readonly signals: ReadonlyMap<string, InboxThreadSignal>
  /** Null is an authoritative absence; undefined is an unavailable owner feed. */
  readonly remoteSignalFor: (runtimeId: string, sessionId: string) => InboxThreadSignal | null | undefined
  /** False until both views answered once, so an empty list can say it is empty instead of still loading. */
  readonly loaded: boolean
  /** Run a provider verb on one item (an Answer names its choice); resolves to the provider's outcome. */
  readonly act: (itemId: string, verb: AttentionProviderVerb, choiceId?: string) => Promise<{ readonly ok: boolean; readonly message: string }>
  /** Mark one item done, the way the Inbox page's Done does; a provider may clear its own record too. */
  readonly done: (itemId: string) => Promise<void>
}

/** Needs you and Other, refreshed by the inbox's `changed` event; empty while the inbox plugin is absent. */
export const useInboxThreadSignals = (options: { readonly enabled: boolean }): InboxThreadSignals => {
  const api = useApi(attentionApi)
  const needsYou = useResource(attentionApi, 'list', { view: 'needs-you', limit: ATTENTION_LIST_LIMIT }, { ...ATTENTION_READ, enabled: options.enabled })
  const other = useResource(attentionApi, 'list', { view: 'other', limit: ATTENTION_LIST_LIMIT }, { ...ATTENTION_READ, enabled: options.enabled })
  const { signals, remoteSignalFor } = useMemo(
    () => splitSignals([...(needsYou.data?.items ?? []), ...(other.data?.items ?? [])], needsYou.data?.availableRemoteInputSources),
    [needsYou.data, other.data],
  )
  const act = useCallback(
    async (itemId: string, verb: AttentionProviderVerb, choiceId?: string) => {
      return api.act({ id: itemId, verb, ...(choiceId !== undefined && { choiceId }) })
    },
    [api],
  )
  const done = useCallback(
    async (itemId: string) => {
      await api.done({ id: itemId })
    },
    [api],
  )
  return { signals, remoteSignalFor, act, done, loaded: needsYou.status === 'success' && other.status === 'success' }
}

export class InboxSignalsModel {
  static readonly signalsOf = signalsOf
  static readonly splitSignals = splitSignals
}
