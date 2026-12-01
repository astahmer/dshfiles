import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StoredEntry } from '@dshfiles/dshx/api'
import type { JsonValue } from '@dshfiles/dshx/json'
import { PluginStorage } from '@dshfiles/dshx/effect/plugin-storage'
import { NodeServices } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Option, Stream } from 'effect'
import { IsolatedSessions } from './isolated-sessions.js'

/** Plugin storage over one Map: a second layer over the same Map is a Host that restarted. */
const memoryStorage = (entries: Map<string, JsonValue>) =>
  PluginStorage.of({
    namespace: 'test',
    get: key => Effect.sync(() => Option.map(Option.fromNullishOr(entries.get(key)), (value): StoredEntry => ({ key, value, updatedAt: 0 }))),
    set: (key, value) =>
      Effect.sync(() => {
        entries.set(key, value)
        return { key, value, updatedAt: 0 }
      }),
    delete: key => Effect.sync(() => entries.delete(key)),
    list: () => Effect.die('unused'),
    listAll: input =>
      Effect.sync(() => [...entries].filter(([key]) => key.startsWith(input?.prefix ?? '')).map(([key, value]) => ({ key, value, updatedAt: 0 }))),
    changes: () => Stream.empty,
  })

/** One Host lifetime: a fresh service over the given storage. */
const host = <A>(entries: Map<string, JsonValue>, use: (isolated: IsolatedSessions['Service']) => Effect.Effect<A>) =>
  IsolatedSessions.use(use).pipe(
    Effect.provide(
      IsolatedSessions.layerWithoutStorage.pipe(Layer.provide(Layer.succeed(PluginStorage, memoryStorage(entries))), Layer.provide(NodeServices.layer)),
    ),
  )

const withFolders = <A, E>(run: (folders: { readonly first: string; readonly second: string }) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), 'isolated-sessions-'))),
    root => run({ first: mkdtempSync(join(root, 'thread-')), second: mkdtempSync(join(root, 'thread-')) }),
    root => Effect.sync(() => rmSync(root, { recursive: true, force: true })),
  )

describe('IsolatedSessions', () => {
  it.effect('keeps the thread workspace a Session isolated into across a Host restart', () =>
    withFolders(folders =>
      Effect.gen(function* () {
        const entries = new Map<string, JsonValue>()
        yield* host(entries, isolated => isolated.set({ sessionId: 'session-a', name: 'thread-a', path: folders.first }))

        const afterRestart = yield* host(entries, isolated =>
          Effect.all([isolated.get('session-a'), isolated.sessionIdsAt(folders.first), isolated.get('session-unknown')]),
        )
        expect(afterRestart).toEqual([{ name: 'thread-a', path: folders.first }, ['session-a'], undefined])
      }),
    ),
  )

  it.effect('forgets a removed workspace for good, and drops a binding whose folder disappeared while DSH was down', () =>
    withFolders(folders =>
      Effect.gen(function* () {
        const entries = new Map<string, JsonValue>()
        yield* host(entries, isolated =>
          Effect.gen(function* () {
            yield* isolated.set({ sessionId: 'session-a', name: 'thread-a', path: folders.first })
            yield* isolated.set({ sessionId: 'session-b', name: 'thread-b', path: folders.second })
            yield* isolated.set({ sessionId: 'session-gone', name: 'thread-gone', path: join(folders.first, 'removed-outside-dsh') })
            yield* isolated.forget(folders.second)
          }),
        )

        const afterRestart = yield* host(entries, isolated => Effect.all([isolated.get('session-a'), isolated.get('session-b'), isolated.get('session-gone')]))
        expect(afterRestart).toEqual([{ name: 'thread-a', path: folders.first }, undefined, undefined])
        expect([...entries.keys()]).toEqual(['session/session-a'])
      }),
    ),
  )

  it.effect('still binds in memory when storage fails', () =>
    Effect.gen(function* () {
      const failing = PluginStorage.of({
        ...memoryStorage(new Map()),
        set: () => Effect.die('storage down'),
        listAll: () => Effect.die('storage down'),
      })
      const found = yield* IsolatedSessions.use(isolated =>
        Effect.andThen(isolated.set({ sessionId: 'session-a', name: 'thread-a', path: '/tmp/thread-a' }), isolated.get('session-a')),
      ).pipe(Effect.provide(IsolatedSessions.layerWithoutStorage.pipe(Layer.provide(Layer.succeed(PluginStorage, failing)), Layer.provide(NodeServices.layer))))
      expect(found).toEqual({ name: 'thread-a', path: '/tmp/thread-a' })
    }),
  )
})
