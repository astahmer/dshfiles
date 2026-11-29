import { defineConfig } from '@dshfiles/dshx'

export default defineConfig({
  name: '@dshfiles/session-controller',
  modules: {
    'draft-client': 'src/draft-client.ts',
    'interruption-api': 'src/interruption-api.ts',
    'continuation-api': 'src/continuation-api.ts',
    'thread-model-api': 'src/thread-model-api.ts',
    'sessions-api': 'src/sessions-api.ts',
    'thread-placement': 'src/thread-placement.ts',
    'turn-admission-api': 'src/turn-admission-api.ts',
  },
  // tsc lowers the Host's TC39 `@Remote` decorators first, as the native build does; the bundler keeps them as is.
  host: { dshxRuntime: 'snapshot', entry: 'build/host/host.js', bundleDependencies: ['@dshfiles/session-log-window'] },
  client: {
    entry: 'src/client-entry.tsx',
    dshxRuntime: 'shared',
    shared: '@dshfiles/shared-runtime',
    // The native build inlines these into its client chunk; they are not browser-roster modules.
    bundleDependencies: [
      '@deepseek-ai/dsh-brand',
      '@deepseek-ai/dsh-deque',
      '@deepseek-ai/dsh-llm',
      '@deepseek-ai/dsh-session',
      '@deepseek-ai/dsh-typert-protocol',
      '@deepseek-ai/dsh-util-crypto',
      '@deepseek-ai/dsh-util-values',
      '@deepseek-ai/dsh-util-workspace-path',
      '@dshfiles/session-source-port',
    ],
  },
  build: { sourcemap: true, declarations: true, minify: true },
})
