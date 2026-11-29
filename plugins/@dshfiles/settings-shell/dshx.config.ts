import { pluginUiVite } from '@dshfiles/plugin-ui/vite'
import { defineConfig } from '@dshfiles/dshx'

export default defineConfig({
  name: '@dshfiles/settings-shell',
  host: { dshxRuntime: 'snapshot', entry: 'src/host.ts' },
  // The settings contract: backlog, memory and Secret Catalog read the one Jev key from this namespace.
  modules: {
    settings: 'src/settings.ts',
    'open-settings': 'src/open-settings.ts',
    'settings-navigation': 'src/settings-navigation.ts',
    'settings-icons': 'src/settings-icons.tsx',
    // The one plugin count (round ten R14), with the bundles API it counts: the Capabilities hub reads it.
    'plugin-counts': 'src/plugin-counts.ts',
  },
  client: { entry: 'src/client.tsx', dshxRuntime: 'shared', shared: '@dshfiles/shared-runtime', vite: { plugins: [pluginUiVite()] } },
  build: { sourcemap: true, declarations: true, minify: true },
})
