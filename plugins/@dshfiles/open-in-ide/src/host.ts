import type {} from '@deepseek-ai/dsh-tools'
import { Api, DshxPlugin } from '@dshfiles/dshx/effect'
import { DshChildProcessSpawner } from '@dshfiles/dshx/effect/child-process-spawner'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { NodeFileSystem } from '@effect/platform-node'
import { Layer } from 'effect'
import { openInIdeApi } from './api.js'
import { Launcher, OpenInIde } from './open-in-ide.js'
import { openInIdeSettings } from './settings.js'

export interface OpenInIdePluginOptions {
  /** Replaces `open -a`, so a test never launches an application. */
  readonly launcher?: Layer.Layer<Launcher>
}

export const createOpenInIdePlugin = (options: OpenInIdePluginOptions = {}) =>
  DshxPlugin.make({
    name: '@dshfiles/open-in-ide',
    settings: [openInIdeSettings],
    inject: ['subprocess'],
    layer: OpenInIde.layer.pipe(
      Layer.provideMerge(options.launcher ?? Launcher.macOs.pipe(Layer.provide(DshChildProcessSpawner.layer))),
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
