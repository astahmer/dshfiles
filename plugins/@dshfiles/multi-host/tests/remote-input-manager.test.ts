import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { DshxPlugin } from '@dshfiles/dshx/effect'
import { createTestHost } from '@dshfiles/dshx/testing'
import { Effect, Layer, Queue, Schema, Stream } from 'effect'
import { expect, test, vi } from 'vitest'
import { attentionListSchema, remoteInputSource } from '../../activity-timeline/src/attention-api.js'
import activity from '../../activity-timeline/src/host.js'
import { Connectors } from '../src/connectors/connectors.js'
import type { Gateway } from '../src/connectors/gateway.js'
import { HostDirectory } from '../src/host-directory.js'
import type { OwnerInputFrame } from '../src/owner-input-feed.js'
import { remoteInputAttention } from '../src/remote-input-attention.js'
import { RemoteThreads } from '../src/remote-threads.js'
import { RuntimePool } from '../src/runtime-pool.js'
import { dataLayer } from './fixtures/data-runtime.js'

// Test current source on both sides, not whichever Activity Timeline bundle was last built locally.
vi.mock('@dshfiles/activity-timeline/attention-api', () => import('../../activity-timeline/src/attention-api.js'))

const runtimeId = '10000000-0000-4000-8000-000000000011'
const source = remoteInputSource(runtimeId)
const envelope = Schema.Struct({ result: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Struct({ output: attentionListSchema }) }) })
const baseline: OwnerInputFrame = {
  type: 'snapshot',
  rows: [
    { sessionId: 'unopened-question', kinds: ['question'] },
    { sessionId: 'unopened-approval', kinds: ['approval'] },
  ],
}

// The transport's decoded frames are scripted; the manager worker, directory, pool, registered attention API and JSON store are real.
test('reconciles unopened owner waits through the manager Inbox across hide and reconnect', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-input-manager-'))
  const host = await createTestHost()
  vi.stubEnv('DSH_HOME', home)
  try {
    // Activity Timeline only uses this injection to order startup, not to call the service.
    host.ctx.provide('agents', {} as never)
    await host.ctx.plugin(Storage)
    await host.ctx.plugin(StorageJson, { root: join(home, 'storage') })
    await host.ctx.plugin(StorageDomain, { backend: 'json' })
    const first = Effect.runSync(Queue.unbounded<OwnerInputFrame>())
    const next = Effect.runSync(Queue.unbounded<OwnerInputFrame>())
    let generations = 0
    let stopped = 0
    const forbidden = vi.fn(() => Effect.die('Input status must not inspect Session history or claim requests'))
    const identity = {
      protocolVersion: 1,
      runtimeId,
      profile: 'test',
      homeLeaf: 'dsh-home',
      dshVersion: '0.2.2-rc.2',
      capabilities: ['workspace', 'session', 'agent'],
    } as const
    const launchUrl = 'http://127.0.0.1:1/?token=fixture-token-12345678'
    const gateway: Gateway = {
      origin: 'http://127.0.0.1:1',
      launchUrl,
      closed: Effect.never,
      run: forbidden,
      follow: forbidden,
      stream: forbidden,
      events: Stream.unwrap(Effect.die('Must not subscribe to native events')),
      answerEvent: forbidden,
      pluginApi: () => forbidden,
      api: method => (method === 'identity' ? Effect.succeed(identity) : forbidden()),
      inputStatus: Stream.unwrap(Effect.sync(() => Stream.fromQueue(++generations === 1 ? first : next))).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            stopped++
          }),
        ),
      ),
    }
    const registered = Promise.withResolvers<{ directory: HostDirectory['Service']; threads: RemoteThreads['Service'] }>()
    const setup = Layer.effectDiscard(
      Effect.gen(function* () {
        const directory = yield* HostDirectory
        const threads = yield* RemoteThreads
        yield* directory.upsertHost({
          schemaVersion: 2,
          id: 'fixture-owner',
          name: 'Fixture owner',
          connector: { kind: 'local' },
          hidden: false,
          createdAt: '2026-11-01T00:00:00Z',
        })
        yield* directory.upsertRuntime({
          schemaVersion: 2,
          id: runtimeId,
          hostId: 'fixture-owner',
          name: 'Fixture runtime',
          locator: { kind: 'local', launchUrl },
          identity,
          createdAt: '2026-11-01T00:00:00Z',
        })
        registered.resolve({ directory, threads })
      }),
    )
    const layer = remoteInputAttention.pipe(
      Layer.provideMerge(RuntimePool.layer),
      Layer.provideMerge(setup),
      Layer.provide(Layer.succeed(Connectors, Connectors.of({ connect: () => Effect.succeed(gateway) }))),
      Layer.provideMerge(dataLayer({ DSH_HOME: home })),
    )
    const list = async (view: 'needs-you' | 'closed') => {
      const response = await host.connection.requestApi({
        packageId: '@dshfiles/activity-timeline',
        apiId: 'attention',
        method: 'list',
        version: 1,
        input: { view },
      })
      return Schema.decodeUnknownSync(envelope)(await response.json()).result.value.output
    }
    const setHidden = async (hidden: boolean) => Effect.runPromise((await registered.promise).directory.setHostHidden({ id: 'fixture-owner', hidden }))
    await Effect.runPromise(Queue.offer(first, baseline))
    await host.mount(DshxPlugin.make({ name: 'fixture-manager', layer }), { packageId: '@dshfiles/multi-host' })
    expect(generations).toBe(0)
    await host.mount(activity, { packageId: '@dshfiles/activity-timeline' })
    await expect
      .poll(async () => (await list('needs-you')).items.map(item => [item.subject, item.reason]))
      .toEqual(
        expect.arrayContaining([
          [{ kind: 'remote-session', runtimeId, id: 'unopened-question' }, 'Input needed'],
          [{ kind: 'remote-session', runtimeId, id: 'unopened-approval' }, 'Approval needed'],
        ]),
      )
    const ids = (await list('needs-you')).items.map(item => item.id).sort()
    expect(ids).toHaveLength(2)
    expect(await Effect.runPromise((await registered.promise).threads.list)).toEqual([])
    await setHidden(true)
    await expect.poll(() => stopped).toBe(1)
    await expect
      .poll(async () => {
        const { items, availableRemoteInputSources } = await list('needs-you')
        return { items, availableRemoteInputSources }
      })
      .toEqual({ items: [], availableRemoteInputSources: [] })
    expect((await list('closed')).counts.closed).toBe(0)
    await Effect.runPromise(Queue.offer(first, { type: 'snapshot', rows: [] }))
    await Effect.runPromise(Queue.offer(next, baseline))
    await setHidden(false)
    await expect.poll(async () => (await list('needs-you')).items.map(item => item.id).sort()).toEqual(ids)
    expect(generations).toBe(2)
    expect((await list('needs-you')).availableRemoteInputSources).toEqual([source])
    expect((await list('closed')).counts.closed).toBe(0)
    await Effect.runPromise(Queue.offer(next, { type: 'snapshot', rows: [] }))
    await expect.poll(async () => (await list('closed')).items.map(item => item.id).sort()).toEqual(ids)
    expect(forbidden).not.toHaveBeenCalled()
  } finally {
    await host.dispose()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
