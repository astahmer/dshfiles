import { PluginStorage } from '@dshfiles/dshx/effect/plugin-storage'
import { Context, Effect, FileSystem, Layer, Option, Ref, Schema } from 'effect'

/**
 * Where the Session → thread workspace bindings `jj_thread_isolate` makes are kept, so a Session that isolated before a
 * Host restart still opens, reports and lands its thread workspace afterwards.
 */
export const ISOLATED_SESSIONS_NAMESPACE = '@dshfiles/jj-integration-isolated-sessions'
const KEY_PREFIX = 'session/'

export interface IsolatedWorkspace {
  readonly name: string
  readonly path: string
}

const bindingSchema = Schema.Struct({ name: Schema.String, path: Schema.String })
const decodeBinding = Schema.decodeUnknownOption(bindingSchema)

type Bindings = ReadonlyMap<string, IsolatedWorkspace>

/**
 * Keeps the bindings in memory and, with storage, writes each one through. The stored bindings load once, on first use,
 * minus those whose folder is gone. A storage failure only costs durability: the binding still holds until the Host stops.
 */
const make = (durable: { readonly storage: PluginStorage['Service']; readonly exists: (path: string) => Effect.Effect<boolean> } | undefined) =>
  Effect.gen(function* () {
    const storage = durable?.storage
    const workspaces = yield* Ref.make<Bindings>(new Map())
    const durably = (operation: string, effect: Effect.Effect<unknown, unknown>) =>
      effect.pipe(
        Effect.asVoid,
        Effect.catchCause(cause => Effect.logWarning(`jj-integration could not ${operation} thread workspace bindings; they last until DSH restarts.`, cause)),
      )

    const load = Effect.gen(function* () {
      if (durable === undefined || storage === undefined) return
      const entries = yield* storage.listAll({ prefix: KEY_PREFIX })
      const stored = entries.flatMap(entry => {
        const binding = decodeBinding(entry.value)
        return Option.isSome(binding) ? [[entry.key.slice(KEY_PREFIX.length), binding.value] as const] : []
      })
      const present = yield* Effect.forEach(stored, ([, binding]) => durable.exists(binding.path), { concurrency: 8 })
      const kept = stored.filter((_, index) => present[index] === true)
      const gone = stored.filter((_, index) => present[index] !== true)
      // A binding made before the load finished is newer than the stored one.
      yield* Ref.update(workspaces, current => new Map([...kept, ...current]))
      yield* Effect.forEach(gone, ([sessionId]) => storage.delete(`${KEY_PREFIX}${sessionId}`), { discard: true })
    }).pipe((effect: Effect.Effect<void, unknown>) => durably('read', effect), Effect.withSpan('jj-integration isolated sessions load'))
    const loaded = yield* Effect.cached(load)
    const current = Effect.andThen(loaded, Ref.get(workspaces))

    return IsolatedSessions.of({
      get: sessionId => Effect.map(current, bindings => bindings.get(sessionId)),
      set: input =>
        Effect.gen(function* () {
          yield* loaded
          const binding = { name: input.name, path: input.path }
          yield* Ref.update(workspaces, bindings => new Map([...bindings, [input.sessionId, binding]]))
          if (storage !== undefined) yield* durably('write', storage.set(`${KEY_PREFIX}${input.sessionId}`, binding))
        }),
      sessionIdsAt: path => Effect.map(current, bindings => [...bindings].flatMap(([sessionId, workspace]) => (workspace.path === path ? [sessionId] : []))),
      forget: path =>
        Effect.gen(function* () {
          yield* loaded
          const forgotten = yield* Ref.modify(workspaces, bindings => {
            const removed = [...bindings].filter(([, workspace]) => workspace.path === path).map(([sessionId]) => sessionId)
            return [removed, new Map([...bindings].filter(([, workspace]) => workspace.path !== path))] as const
          })
          if (storage === undefined) return
          yield* durably(
            'remove',
            Effect.forEach(forgotten, sessionId => storage.delete(`${KEY_PREFIX}${sessionId}`), { discard: true }),
          )
        }),
    })
  })

/** Session ids that isolated their working directory into a thread workspace, with that workspace. */
export class IsolatedSessions extends Context.Service<
  IsolatedSessions,
  {
    readonly get: (sessionId: string) => Effect.Effect<IsolatedWorkspace | undefined>
    readonly set: (input: { readonly sessionId: string; readonly name: string; readonly path: string }) => Effect.Effect<void>
    readonly sessionIdsAt: (path: string) => Effect.Effect<readonly string[]>
    readonly forget: (path: string) => Effect.Effect<void>
  }
>()('@dshfiles/jj-integration/IsolatedSessions') {
  static readonly layerWithoutStorage = Layer.effect(
    IsolatedSessions,
    Effect.gen(function* () {
      const storage = yield* PluginStorage
      const fileSystem = yield* FileSystem.FileSystem
      return yield* make({ storage, exists: path => fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false)) })
    }),
  )
  static readonly layer = IsolatedSessions.layerWithoutStorage.pipe(Layer.provide(PluginStorage.layerFor(ISOLATED_SESSIONS_NAMESPACE)))
  /** Bindings that end with the Host, for tests that need neither storage nor a restart. */
  static readonly memory = Layer.effect(IsolatedSessions, make(undefined))
}
