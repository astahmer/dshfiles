import { DshxPlugin } from '@dshfiles/dshx/effect'
import { Cause, Effect, Layer, Schedule } from 'effect'
import { BacklogSettingsTag } from './backlog-settings.js'
import type { BacklogItem } from './item.js'
import type { BacklogSettings } from './settings.js'
import { BacklogStore } from './store.js'
import type { SyncBinding } from './sync-model.js'
import { SyncSources, type StoredRef } from './sync-sources.js'
import { ThreadStart } from './thread-start.js'

/** Every tag the dispatcher and its agents own starts with this: an item that carries one is never dispatched again. */
const AGENT_TAG_PREFIX = 'agent:'
/** Put on an item as its thread starts; the agent replaces it with the outcome tag. Counts toward the running limit. */
const TRIAGING_TAG = 'agent:triaging'
/** Put on an item whose thread could not start, so a broken setup does not retry every minute. */
const FAILED_TAG = 'agent:dispatch-failed'
const MAX_TAGS = 20
const CALLER = { kind: 'plugin', packageId: '@dshfiles/backlog' } as const

/** The routing brief every dispatched thread opens with, before the item's own context. */
const DEFAULT_PROMPT = `This item was imported from the issue tracker and dispatched to you automatically. Triage it, act on the outcome, and keep the item's tags current: the backlog, not the tracker, is where this work is followed.

Tags: the item carries \`agent:triaging\`. Replace it (backlog_update \`tags\`, keeping every other tag) with exactly one outcome tag as soon as you know it: \`agent:investigating\`, \`agent:proposal-ready\`, \`agent:needs-spec\` or \`agent:spec-ready\`. You may add descriptive tags (area, component) of your own.

1. Read the item with backlog_get and explore the codebase it concerns before deciding anything.
2. If the item is a bug (kind \`bug\` or a \`bug\` tag): tag it \`agent:investigating\`, find where the bug comes from, then write and test a fix in this thread's workspace. Iterate on your own until the tests pass. Comment on the item with the root cause and what you changed, tag it \`agent:proposal-ready\` and set attention \`needs-input\` so the user reviews it.
3. Otherwise, judge whether the item says enough to implement and whether the task is simple.
   - Simple and clear: implement it the same way, then tag \`agent:proposal-ready\` and set attention \`needs-input\`.
   - Missing context or not simple: tag \`agent:needs-spec\`, write your understanding and the open questions as a draft \`plan\`, ask the user those questions with ask_user_question (non-blocking) and set attention \`needs-input\`. Once they answer, turn the plan into a spec with acceptance \`criteria\`, set \`planApproval: pending\`, tag \`agent:spec-ready\` and wait: the user decides when the implementation starts.

Never push, never land or merge into main, and never write to the issue tracker: the user decides what is integrated.`

/** The settings that drive the dispatcher. */
type DispatchSettings = Pick<
  BacklogSettings,
  'autoDispatch' | 'autoDispatchBindings' | 'autoDispatchMaxRunning' | 'autoDispatchAgent' | 'autoDispatchProvider' | 'autoDispatchModel' | 'autoDispatchPrompt'
>

const isOpen = (item: Pick<BacklogItem, 'status'>): boolean => item.status !== 'done' && item.status !== 'dropped'

/** The bindings whose items this Host dispatches: enabled, pulling, owned here, and listed when the setting lists any. */
const bindingsOf = (input: {
  readonly bindings: readonly Pick<SyncBinding, 'id' | 'enabled' | 'direction' | 'ownerHostId'>[]
  readonly listed: readonly string[]; readonly hostId: string }): Set<string> =>
  new Set(
    input.bindings
      .filter(
        binding =>
          binding.enabled &&
          binding.direction !== 'push' &&
          binding.ownerHostId === input.hostId &&
          (input.listed.length === 0 || input.listed.includes(binding.id)),
      )
      .map(binding => binding.id),
  )

/**
 * The items to dispatch now, oldest first: linked through a dispatched binding, open, with no `agent:` tag and no thread
 * yet. While `maxRunning` items are still `agent:triaging`, none is picked, so a slow agent bounds the spend.
 */
const candidates = (input: {
  readonly refs: readonly StoredRef[]
  readonly bindings: ReadonlySet<string>
  readonly items: readonly Pick<BacklogItem, 'id' | 'status' | 'tags' | 'links'>[]
  readonly maxRunning: number
}): number[] => {
  const linked = new Set(input.refs.filter(entry => input.bindings.has(entry.ref.bindingId)).map(entry => entry.itemId))
  const mine = input.items.filter(item => linked.has(item.id) && isOpen(item))
  const running = mine.filter(item => item.tags.includes(TRIAGING_TAG)).length
  const slots = Math.max(0, input.maxRunning - running)
  if (slots === 0) return []
  return mine
    .filter(item => !item.tags.some(tag => tag.startsWith(AGENT_TAG_PREFIX)) && !item.links.some(link => link.type === 'thread'))
    .map(item => item.id)
    .sort((left, right) => left - right)
    .slice(0, slots)
}

/** The thread start a dispatch asks for: the agent when one is set, else the provider and model, else the Host default. */
const startOf = (settings: DispatchSettings, id: number) => {
  const agent = settings.autoDispatchAgent.trim().replace(/^@/u, '')
  const provider = settings.autoDispatchProvider.trim()
  const model = settings.autoDispatchModel.trim()
  const prompt = settings.autoDispatchPrompt.trim()
  return {
    ids: [id],
    message: prompt === '' ? DEFAULT_PROMPT : prompt,
    ...(agent !== '' && { agent }),
    ...(agent === '' && provider !== '' && model !== '' && { provider, model }),
  }
}

/**
 * One dispatcher pass: items a remote sync linked and no agent has taken yet start one thread each with the routing
 * brief. Off by default. A pass with nothing to dispatch reads the store only, never a model.
 */
const makeTick = Effect.gen(function* () {
    const settings = yield* BacklogSettingsTag
    const sources = yield* SyncSources
    const store = yield* BacklogStore
    const threads = yield* ThreadStart

    const dispatch = Effect.fn('backlog auto dispatch item')(function* (current: DispatchSettings, item: BacklogItem) {
      yield* Effect.annotateCurrentSpan({ 'dshx.plugin.package': '@dshfiles/backlog', 'dshx.backlog.item_id': item.id })
      const tagged = yield* store.update({ id: item.id, tags: [...item.tags, TRIAGING_TAG].slice(-MAX_TAGS), actor: { kind: 'system' } })
      if (!tagged.ok) return
      const started = yield* Effect.result(threads.start(startOf(current, item.id), CALLER))
      if (started._tag === 'Success') {
        yield* Effect.annotateCurrentSpan('dshx.backlog.started_thread', started.success.sessionId)
        return
      }
      yield* Effect.annotateCurrentSpan({ 'error.type': started.failure._tag })
      const tags = [...item.tags.filter(tag => tag !== TRIAGING_TAG), FAILED_TAG].slice(-MAX_TAGS)
      yield* store.update({ id: item.id, tags, actor: { kind: 'system' } })
      yield* store.comment({
        id: item.id,
        text: `Auto-dispatch could not start a thread: ${started.failure.message.slice(0, 500)} Fix it in Backlog settings (autoDispatchAgent, or the provider and model), then remove the ${FAILED_TAG} tag to dispatch this item again, or start a thread from its menu.`,
        actor: { kind: 'system' },
      })
    })

    return Effect.gen(function* () {
      const current = yield* settings.get
      if (!current.autoDispatch) return
      const config = yield* sources.snapshot
      const bindings = bindingsOf({ bindings: config.bindings, listed: current.autoDispatchBindings, hostId: sources.hostId })
      if (bindings.size === 0) return
      const refs = (yield* sources.refs).filter(entry => bindings.has(entry.ref.bindingId))
      if (refs.length === 0) return
      const { items } = yield* store.getMany([...new Set(refs.map(entry => entry.itemId))])
      const picked = candidates({ refs, bindings, items: items.map(detail => detail.item), maxRunning: current.autoDispatchMaxRunning })
      // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- at most a few starts per tick, one after the other so the Host is not flooded.
      for (const id of picked) {
        const item = items.find(detail => detail.item.id === id)?.item
        if (item !== undefined) yield* dispatch(current, item)
      }
    }).pipe(Effect.catchCause(cause => (Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logWarning('backlog auto-dispatch failed', cause))))
})

/** Auto-dispatch runs a pass every minute; a failing pass is logged and the next one retries. */
export const AutoDispatchLoop = Layer.effectDiscard(
  Effect.gen(function* () {
    const tick = yield* makeTick
    yield* DshxPlugin.worker(Effect.sleep('1 minute').pipe(Effect.andThen(Effect.repeat(tick, Schedule.spaced('1 minute')))))
  }),
)

export class AutoDispatchModel {
  static readonly agentTagPrefix = AGENT_TAG_PREFIX
  static readonly triagingTag = TRIAGING_TAG
  static readonly failedTag = FAILED_TAG
  static readonly defaultPrompt = DEFAULT_PROMPT
  static readonly bindingsOf = bindingsOf
  static readonly candidates = candidates
  static readonly startOf = startOf
  /** Builds one pass from the services, as the loop does; tests run it without waiting a minute. */
  static readonly makeTick = makeTick
}
