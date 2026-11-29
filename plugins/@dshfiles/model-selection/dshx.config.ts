import { defineConfig } from '@dshfiles/dshx'

export default defineConfig({
  name: '@dshfiles/model-selection',
  host: { dshxRuntime: 'snapshot', entry: 'src/host.ts' },
  client: {
    dshxRuntime: 'shared',
    shared: '@dshfiles/shared-runtime',
    entry: 'src/client-entry.tsx',
    // Native non-roster utilities: inline them, never add a missing browser module. typert-protocol carries the
    // RemoteError a cancelled handoff question answers with, as session-controller inlines it.
    bundleDependencies: ['@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/dsh-util-values'],
  },
  build: { sourcemap: true, declarations: true, minify: true },
})
