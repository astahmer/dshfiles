import { pluginUiVite } from '@dshfiles/plugin-ui/vite'
import { defineConfig } from '@dshfiles/dshx'

export default defineConfig({
  name: '@dshfiles/pull-request-viewer',
  host: {
    dshxRuntime: 'snapshot',
    entry: 'src/host.ts',
    bundleDependencies: ['@dshfiles/git-cli', '@dshfiles/jj-cli', '@dshfiles/session-controller', '@dshfiles/vcs-provider-port'],
  },
  client: { entry: 'src/client.tsx', dshxRuntime: 'shared', shared: '@dshfiles/shared-runtime', vite: { plugins: [pluginUiVite()] } },
  build: { sourcemap: true, declarations: true, minify: true },
})
