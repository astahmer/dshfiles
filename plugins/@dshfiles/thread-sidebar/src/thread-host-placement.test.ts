import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineApi, type ApiHostInput } from '@dshfiles/dshx/api'
import { HostContext } from '@dshfiles/dshx/effect'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { defineHost } from '@dshfiles/dshx/host'
import { createTestHost } from '@dshfiles/dshx/testing'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { Effect, Layer } from 'effect'
import { expect, it } from 'vitest'
import { ThreadActions } from './thread-host-promise.js'
import { SidebarSettings, type SidebarSettingsValue } from './sidebar-settings.js'
import { threadSidebarSettings } from './settings.js'
import { ThreadSubscriptions } from './subscriptions-store.js'
import { jsonStorageDomain } from './storage.test-support.js'

it('forwards explicit placement through the real ThreadActions Host adapter to the Session create contract', async () => {
  const root = await mkdtemp(join(tmpdir(), 'placement-tool-'))
  const host = await createTestHost()
  const received: Array<ApiHostInput<typeof sessionsApi.methods.create>> = []
  // Project the existing canonical method for this boundary fixture; no argument schemas are restated.
  const owner = sessionsApi.owner
  if (owner === undefined) throw new Error('The Session create contract must declare its owner.')
  const createOnly = defineApi({
    owner,
    id: sessionsApi.id,
    version: sessionsApi.version,
    methods: { create: sessionsApi.methods.create },
  })
  try {
    await host.mount(
      defineHost({
        name: '@dshfiles/session-controller',
        apis: [
          createOnly.host({
            create: ({ input }) => {
              received.push(input)
              return { sessionId: 'created' }
            },
          }),
        ],
      }),
      { packageId: '@dshfiles/session-controller' },
    )
    const settings = SidebarSettings.layer.pipe(Layer.provide(Settings.layerTest<SidebarSettingsValue>('thread-sidebar', threadSidebarSettings.schema({}))))
    const subscriptions = ThreadSubscriptions.layer.pipe(Layer.provide(jsonStorageDomain(root)))
    const layer = ThreadActions.layer.pipe(
      Layer.provide(settings),
      Layer.provide(subscriptions),
      Layer.provide(HostContext.layer({ ctx: host.ctx, packageId: '@dshfiles/thread-sidebar' })),
    )
    await Effect.runPromise(
      ThreadActions.use(actions =>
        actions.create({
          caller: { kind: 'plugin', packageId: '@test/caller' },
          input: { projectId: 'original', placement: { kind: 'isolated', base: 'exact/base' }, notifyCreator: false },
        }),
      ).pipe(Effect.provide(layer)),
    )
    expect(received).toEqual([{ projectId: 'original', placement: { kind: 'isolated', base: 'exact/base' } }])
  } finally {
    await host.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
