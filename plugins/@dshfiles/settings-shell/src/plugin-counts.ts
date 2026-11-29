import type { PluginBundle } from './shell-api.js'

/**
 * The one plugin count every view shows (round ten R14): a plugin is one installed package (a bundle), whatever source
 * it comes from, and it is on when its switch is. A package that adds several parts (Loader rows) still counts once.
 * Published as `@dshfiles/settings-shell/plugin-counts`: a client reads the bundles with
 * `useApi(settingsShellApi).bundles({})` and counts them here, so Plugins by category and the Capabilities hub agree.
 */
/** How many installed plugins are on, out of all of them. */
export interface PluginCounts {
  readonly enabled: number
  readonly total: number
}

export const pluginCounts = (bundles: readonly Pick<PluginBundle, 'enabled'>[]): PluginCounts => ({
  enabled: bundles.filter(bundle => bundle.enabled).length,
  total: bundles.length,
})

export { settingsShellApi, type PluginBundle } from './shell-api.js'
