import { defineConfig } from '@dshfiles/dshx'

export default defineConfig({
  name: '@dshfiles/keep-awake',
  host: { dshxRuntime: 'snapshot', entry: 'src/host.ts' },
  build: { sourcemap: true, declarations: true, minify: false },
})
