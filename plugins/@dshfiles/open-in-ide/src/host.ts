import type {} from '@deepseek-ai/dsh-tools'
import { Api, DshxPlugin } from '@dshfiles/dshx/effect'
import { DshChildProcessSpawner } from '@dshfiles/dshx/effect/child-process-spawner'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { NodeFileSystem } from '@effect/platform-node'
import { Layer } from 'effect'
import { openInIdeApi } from './api.js'
import { Launcher, OpenInIde, ThreadFolder, Threads } from './open-in-ide.js'
import { openInIdeSettings } from './settings.js'

export interface OpenInIdePluginOptions {
  /** Replaces `/usr/bin/open -a`, so a test never launches an application. */
  readonly launcher?: Layer.Layer<Launcher>
  /** The Host platform the default launcher checks; a test sets it to see the refusal on another platform. */
  readonly platform?: string
  /** Replaces the Host's thread lookups (multi-host, Session controller, jj-integration). */
  readonly threads?: Layer.Layer<Threads>
}

export const createOpenInIdePlugin = (options: OpenInIdePluginOptions = {}) =>
  DshxPlugin.make({
    name: '@dshfiles/open-in-ide',
    settings: [openInIdeSettings],
    inject: ['subprocess'],
    layer: OpenInIde.layer.pipe(
      Layer.provideMerge(options.launcher ?? Launcher.system(options.platform).pipe(Layer.provide(DshChildProcessSpawner.layer))),
      Layer.provideMerge(ThreadFolder.layer),
      Layer.provideMerge(options.threads ?? Threads.host),
      Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, HostApis.layer, Settings.layer(openInIdeSettings))),
    ),
    apis: [
      Api.bind(openInIdeApi, {
        settings: () => OpenInIde.use(service => service.settings),
        target: (input, call) => OpenInIde.use(service => service.target(input, call.caller)),
        open: (input, call) => OpenInIde.use(service => service.open(input, call.caller)),
      }),
    ],
  })

export default createOpenInIdePlugin()
