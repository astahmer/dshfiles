import { Api, DshxPlugin, HostContext } from '@dshfiles/dshx/effect'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { Duration, Effect, Layer, Schedule } from 'effect'
import { keepAwakeApi } from './api.js'
import { KeepAwake } from './keeper.js'
import { Inhibitor } from './inhibitor.js'
import { keepAwakeSettings, type KeepAwakeSettingsValue } from './settings.js'
import { RuntimeWatch } from './watch.js'

/** A turn can start or a job settle at any moment, and the registries are in-memory: a short tick is enough. */
const OBSERVE_INTERVAL = Duration.seconds(5)

const KeepAwakeSettings = Settings.Tag<KeepAwakeSettingsValue>(keepAwakeSettings.namespace)

const Watch = Layer.effectDiscard(
  Effect.gen(function* () {
    const keeper = yield* KeepAwake
    const settings = yield* KeepAwakeSettings
    const host = yield* HostContext
    const pass = Effect.gen(function* () {
      const enabled = (yield* settings.get).enabled
      yield* keeper.settle(RuntimeWatch.settleReasons({ enabled, snapshot: RuntimeWatch.read(host) }))
    })
    yield* pass.pipe(
      Effect.catchCause(cause => Effect.logError('keep-awake: reading what the Host runs failed', cause)),
      // The setting is read every tick, so turning it off releases the inhibitor without a restart.
      Effect.repeat(Schedule.spaced(OBSERVE_INTERVAL)),
      DshxPlugin.detached,
      Effect.forkScoped,
    )
  }),
)

const KeepAwakeLive = Watch.pipe(
  Layer.provideMerge(KeepAwake.layer),
  Layer.provideMerge(Inhibitor.layer({ platform: process.platform, pid: process.pid })),
  Layer.provideMerge(Settings.layer(keepAwakeSettings)),
)

export default DshxPlugin.make({
  name: '@dshfiles/keep-awake',
  settings: [keepAwakeSettings],
  layer: KeepAwakeLive,
  apis: [Api.bind(keepAwakeApi, { status: () => KeepAwake.use(keeper => keeper.status) })],
})
