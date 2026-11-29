import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

/** One thread a Files or Artifacts page can show. */
export interface ThreadOption {
  readonly id: string
  readonly title: string
}

/** How many recent threads the picker offers; the shown thread is added when it is older. */
export const RECENT_THREAD_LIMIT = 30

const listSchema = Schema.Struct({ ids: Schema.Array(Schema.String), byId: Schema.Record(Schema.String, Schema.Unknown) })
const rowSchema = Schema.Struct({
  id: Schema.String,
  displayTitle: Schema.optional(Schema.String),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.Number,
  blank: Schema.optional(Schema.Boolean),
})

/**
 * The threads a page offers, most recently updated first, as agent-toolkit's Capabilities page does: no blank drafts
 * and no side chats. Rows are decoded one at a time, so one odd row never hides the others.
 */
export const recentThreadOptions = (snapshot: unknown, current?: string, limit = RECENT_THREAD_LIMIT): readonly ThreadOption[] => {
  const list = Schema.decodeUnknownOption(listSchema)(snapshot)
  if (Option.isNone(list)) return []
  const rows = list.value.ids.flatMap(id => Option.toArray(Schema.decodeUnknownOption(rowSchema)(list.value.byId[id])))
  const visible = rows.filter(row => row.blank !== true && !(row.title ?? '').startsWith('btw · ')).toSorted((left, right) => right.updatedAt - left.updatedAt)
  const chosen = visible.slice(0, limit)
  const shown = current === undefined || chosen.some(row => row.id === current) ? [] : rows.filter(row => row.id === current)
  return [...chosen, ...shown].map(row => ({ id: row.id, title: row.displayTitle || row.title || 'New thread' }))
}

/** The Client sessions list, as much of it as the picker reads. */
export interface SessionListSource {
  readonly getSnapshot: () => object
  readonly subscribe: (listener: () => void) => () => void
}

/**
 * Recent thread options over the live sessions list, cached per list snapshot so `useSyncExternalStore` sees a stable
 * value, and the most recent one: what Files and Artifacts show when no thread has been on screen yet, instead of a
 * dead end that asks for a thread while threads exist.
 */
export const createRecentThreads = (list: SessionListSource, current: () => string | undefined) => {
  let cache: { readonly snapshot: object; readonly current: string | undefined; readonly options: readonly ThreadOption[] } | undefined
  const options = (): readonly ThreadOption[] => {
    const snapshot = list.getSnapshot()
    const shown = current()
    if (cache?.snapshot === snapshot && cache.current === shown) return cache.options
    const next = recentThreadOptions(snapshot, shown)
    cache = { snapshot, current: shown, options: next }
    return next
  }
  return {
    options,
    mostRecent: (): string | undefined => options()[0]?.id,
    subscribe: list.subscribe,
  }
}
