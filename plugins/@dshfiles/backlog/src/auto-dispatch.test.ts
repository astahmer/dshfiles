import { DshxEffect } from '@dshfiles/dshx/effect'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { afterEach, beforeEach, describe, expect, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { vi } from 'vitest'
import { AutoDispatchModel } from './auto-dispatch.js'
import { AgentNotFound } from './errors.js'
import type { BacklogSettings } from './settings.js'
import { BacklogStore } from './store.js'
import { fakeLinear } from './sync-fakes.js'
import { BacklogSync } from './sync-service.js'
import { legacyLinearRow, syncTestLayer } from './sync-test-support.js'
import { ThreadStart, type StartThreadInput } from './thread-start.js'

const user = { kind: 'user' } as const

beforeEach(() => {
  for (const name of ['LINEAR_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN']) vi.stubEnv(name, '')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

/** A ThreadStart that records each start, and refuses them all when `fail` is set. */
const fakeThreads = (starts: StartThreadInput[], fail = false) =>
  Layer.succeed(
    ThreadStart,
    ThreadStart.of({
      start: input =>
        fail
          ? Effect.fail(new AgentNotFound({ handle: input.agent ?? 'triage' }))
          : Effect.sync(() => {
              starts.push(input)
              return { sessionId: `session-${String(starts.length)}`, linked: [...input.ids], missing: [] }
            }),
      resume: () => Effect.die('not used'),
      continuationCandidates: () => Effect.succeed([]),
      continueThread: () => Effect.die('not used'),
    }),
  )

const layerOf = (input: { readonly settings: Partial<BacklogSettings>; readonly starts: StartThreadInput[]; readonly fail?: boolean }) => {
  const linear = fakeLinear()
  return {
    linear,
    layer: Layer.mergeAll(
      syncTestLayer({ client: linear.client, rows: [legacyLinearRow], settings: input.settings }),
      fakeThreads(input.starts, input.fail === true),
    ),
  }
}

const tagsOf = (id: number) =>
  Effect.flatMap(BacklogStore, store => Effect.map(store.get(id), found => (found.ok ? [...found.value.item.tags] : [])))

describe('auto-dispatch', () => {
  it.effect('starts one thread per new linked item, holds while the limit is in triage, and never twice', () => {
    const starts: StartThreadInput[] = []
    const { linear, layer } = layerOf({ settings: { autoDispatch: true, autoDispatchMaxRunning: 2, autoDispatchAgent: '@triage' }, starts })
    return Effect.gen(function* () {
      const sync = yield* BacklogSync
      const store = yield* BacklogStore
      yield* sync.saveBinding({ binding: { id: 'linear-eng', direction: 'pull', importNew: true } })
      linear.seed({ title: 'One', labels: ['Bug'] })
      linear.seed({ title: 'Two' })
      linear.seed({ title: 'Three' })
      yield* sync.importAll({ binding: 'linear-eng', actor: user })
      const unlinked = yield* store.capture({ text: 'Captured by hand', actor: user })
      const ids = (yield* store.list({ freshness: 'all', limit: 50 })).items
        .filter(item => item.id !== unlinked.item.id)
        .map(item => item.id)
        .sort((left, right) => left - right)
      const tick = yield* AutoDispatchModel.makeTick

      yield* tick
      expect(starts.map(start => start.ids)).toEqual([[ids[0]], [ids[1]]])
      expect(starts[0]).toMatchObject({ agent: 'triage', message: AutoDispatchModel.defaultPrompt })
      expect(yield* tagsOf(ids[0] ?? 0)).toContain('agent:triaging')
      expect(yield* tagsOf(unlinked.item.id)).toEqual([])

      yield* tick
      expect(starts).toHaveLength(2)

      yield* store.update({ id: ids[0] ?? 0, tags: ['bug', 'agent:proposal-ready'], actor: user })
      yield* tick
      expect(starts.map(start => start.ids)).toEqual([[ids[0]], [ids[1]], [ids[2]]])

      yield* store.update({ id: ids[1] ?? 0, tags: ['agent:needs-spec'], actor: user })
      yield* tick
      expect(starts).toHaveLength(3)
    }).pipe(Effect.provide(layer))
  })

  it.effect('does nothing while it is off', () => {
    const starts: StartThreadInput[] = []
    const { linear, layer } = layerOf({ settings: {}, starts })
    return Effect.gen(function* () {
      const sync = yield* BacklogSync
      yield* sync.saveBinding({ binding: { id: 'linear-eng', direction: 'pull', importNew: true } })
      linear.seed({ title: 'One' })
      yield* sync.importAll({ binding: 'linear-eng', actor: user })
      yield* yield* AutoDispatchModel.makeTick
      expect(starts).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  it.effect('tags an item whose thread cannot start, says how to retry, does not retry on its own, and records its span', () => {
    const starts: StartThreadInput[] = []
    const { linear, layer } = layerOf({ settings: { autoDispatch: true, autoDispatchAgent: 'missing' }, starts, fail: true })
    return Effect.gen(function* () {
      const recorder = yield* Effect.acquireRelease(
        Effect.sync(() => recordSpans()),
        spans => Effect.sync(() => spans[Symbol.dispose]()),
      )
      const sync = yield* BacklogSync
      const store = yield* BacklogStore
      yield* sync.saveBinding({ binding: { id: 'linear-eng', direction: 'pull', importNew: true } })
      linear.seed({ title: 'One' })
      yield* sync.importAll({ binding: 'linear-eng', actor: user })
      const id = (yield* store.list({ freshness: 'all', limit: 50 })).items[0]?.id ?? 0
      const tick = yield* AutoDispatchModel.makeTick
      yield* tick
      expect(yield* tagsOf(id)).toEqual(['agent:dispatch-failed'])
      const found = yield* store.get(id)
      expect(found.ok && found.value.item.events.some(event => event.kind === 'commented' && event.detail.includes('remove the agent:dispatch-failed tag'))).toBe(true)
      yield* tick
      expect(yield* tagsOf(id)).toEqual(['agent:dispatch-failed'])
      expect(recorder.span('backlog auto dispatch item').attributes).toMatchObject({ 'dshx.backlog.item_id': id, 'error.type': 'AgentNotFound' })
    }).pipe(Effect.scoped, Effect.provide(DshxEffect.tracerLayer), Effect.provide(layer))
  })

  it('dispatches only the listed bindings this Host owns, and picks the route from the agent, then the model', () => {
    const binding = (id: string, overrides: { readonly direction?: 'pull' | 'push'; readonly ownerHostId?: string; readonly enabled?: boolean } = {}) => ({
      id,
      enabled: true,
      direction: 'pull' as const,
      ownerHostId: 'host-a',
      ...overrides,
    })
    const bindings = [binding('a'), binding('b', { direction: 'push' }), binding('c', { ownerHostId: 'host-b' }), binding('d', { enabled: false }), binding('e')]
    expect([...AutoDispatchModel.bindingsOf({ bindings, listed: [], hostId: 'host-a' })]).toEqual(['a', 'e'])
    expect([...AutoDispatchModel.bindingsOf({ bindings, listed: ['e', 'c'], hostId: 'host-a' })]).toEqual(['e'])

    const settings = {
      autoDispatch: true,
      autoDispatchBindings: [],
      autoDispatchMaxRunning: 3,
      autoDispatchAgent: '',
      autoDispatchProvider: 'deepseek',
      autoDispatchModel: 'flash',
      autoDispatchPrompt: '  Custom brief  ',
    }
    expect(AutoDispatchModel.startOf(settings, 4)).toEqual({ ids: [4], message: 'Custom brief', provider: 'deepseek', model: 'flash' })
    expect(AutoDispatchModel.startOf({ ...settings, autoDispatchAgent: '@luna', autoDispatchPrompt: '' }, 4)).toEqual({
      ids: [4],
      message: AutoDispatchModel.defaultPrompt,
      agent: 'luna',
    })
  })
})
