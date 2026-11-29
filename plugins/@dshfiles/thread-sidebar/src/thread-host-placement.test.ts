import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineApi, isApiError, PluginApiError, type ApiHostInput } from '@dshfiles/dshx/api'
import { HostContext } from '@dshfiles/dshx/effect'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { createHostApiClient, defineHost } from '@dshfiles/dshx/host'
import { createTestHost } from '@dshfiles/dshx/testing'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { Effect, Layer } from 'effect'
import { afterEach, expect, it } from 'vitest'
import { threadActionsApi } from './thread-actions-api.js'
import { ThreadActions } from './thread-host-promise.js'
import { SidebarSettings, type SidebarSettingsValue } from './sidebar-settings.js'
import { threadSidebarSettings } from './settings.js'
import { ThreadSubscriptions } from './subscriptions-store.js'
import { jsonStorageDomain } from './storage.test-support.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const fixture = async (refuse = false) => {
  const root = await mkdtemp(join(tmpdir(), 'placement-tool-'))
  const host = await createTestHost()
  cleanups.push(async () => {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  })
  host.ctx.provide('workspaceRegistry', { list: () => [{ id: 'registered', title: 'project', path: '/registered', sessionIds: new Set<string>() }] })
  const received: Array<ApiHostInput<typeof sessionsApi.methods.create>> = []
  const created: string[] = []
  const owner = sessionsApi.owner
  if (owner === undefined) throw new Error('The Session create contract must declare its owner.')
  const createOnly = defineApi({ owner, id: sessionsApi.id, version: sessionsApi.version, methods: { create: sessionsApi.methods.create } })
  await host.mount(
    defineHost({
      name: owner,
      apis: [
        createOnly.host({
          create: ({ input }) => {
            received.push(input)
            if (refuse) throw new PluginApiError('No available workspace provider; enable a provider and retry.', { code: 'placement-provider-unavailable' })
            created.push('created')
            return { sessionId: 'created' }
          },
        }),
      ],
    }),
    { packageId: owner },
  )
  const settings = SidebarSettings.layer.pipe(Layer.provide(Settings.layerTest<SidebarSettingsValue>('thread-sidebar', threadSidebarSettings.schema({}))))
  const subscriptions = ThreadSubscriptions.layer.pipe(Layer.provide(jsonStorageDomain(root)))
  const layer = ThreadActions.layer.pipe(
    Layer.provide(settings),
    Layer.provide(subscriptions),
    Layer.provide(HostContext.layer({ ctx: host.ctx, packageId: '@dshfiles/thread-sidebar' })),
  )
  const unused = () => {
    throw new Error('unused fixture method')
  }
  await host.mount(
    defineHost({
      name: '@dshfiles/thread-sidebar',
      apis: [
        threadActionsApi.host({
          list: unused,
          status: unused,
          references: unused,
          archive: unused,
          unarchive: unused,
          settle: unused,
          unsettle: unused,
          pin: unused,
          unpin: unused,
          rename: unused,
          fork: unused,
          continueIn: unused,
          prompt: unused,
          stop: unused,
          selectModel: unused,
          fanOut: unused,
          projectList: unused,
          projectRegister: unused,
          projectRename: unused,
          projectDelete: unused,
          projectReorder: unused,
          move: unused,
          create: ({ input, caller }) => Effect.runPromise(ThreadActions.use(actions => actions.create({ input, caller })).pipe(Effect.provide(layer))),
        }),
      ],
    }),
    { packageId: '@dshfiles/thread-sidebar' },
  )
  return { host, received, created, client: createHostApiClient(host.ctx, threadActionsApi, '@test/caller') }
}

it('forwards explicit placement through the real ThreadActions Host adapter to the Session create contract', async () => {
  const f = await fixture()
  await f.host.runTool({
    name: 'thread_create',
    arguments: { projectId: 'original', placement: { kind: 'isolated', base: 'exact/base' }, notifyCreator: false },
  })
  expect(f.received).toEqual([{ projectId: 'original', placement: { kind: 'isolated', base: 'exact/base' } }])
})

it.each([{ cwd: '/registered' }, { projectId: 'original', cwd: '/registered' }])(
  'does not normalize explicit raw tool arguments past canonical Session validation: %j',
  async raw => {
    const f = await fixture()
    const result = await f.host.runTool({
      name: 'thread_create',
      arguments: { ...raw, placement: { kind: 'isolated', base: 'exact/base' }, notifyCreator: false },
    })
    expect(f.received).toEqual([])
    expect(f.created).toEqual([])
    expect(JSON.stringify(result)).toContain(raw.projectId === undefined ? 'Isolated placement requires projectId' : 'Name a project or a directory, not both')
  },
)

it('keeps an explicit existing cwd raw instead of upgrading it to its registered project', async () => {
  const f = await fixture()
  await f.host.runTool({ name: 'thread_create', arguments: { cwd: '/registered', placement: { kind: 'existing' }, notifyCreator: false } })
  expect(f.received).toEqual([{ cwd: '/registered', placement: { kind: 'existing' } }])
})

it('preserves the real HostClient remoteCode through the actual adapter and outer API transport', async () => {
  const f = await fixture(true)
  const failure = await f.client.create({ projectId: 'original', placement: { kind: 'isolated' }, notifyCreator: false }).catch(error => error)
  expect(isApiError(failure)).toBe(true)
  if (!isApiError(failure)) throw new Error('Expected a public API error')
  expect(failure.remoteCode).toBe('placement-provider-unavailable')
  expect(f.created).toEqual([])
})
