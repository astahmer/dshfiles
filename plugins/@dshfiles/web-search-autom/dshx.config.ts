import { defineConfig } from '@dshfiles/dshx'

export default defineConfig({
  name: '@dshfiles/web-search-autom',
  host: { dshxRuntime: 'snapshot', entry: 'src/host.ts', bundleDependencies: ['@dshfiles/credential-port'] },
  build: { sourcemap: true, declarations: true },
})
