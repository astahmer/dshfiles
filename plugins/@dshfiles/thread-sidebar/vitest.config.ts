import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// react-dom is installed for the shared UI kit only; the render test borrows it
// (same pnpm react@18.3.1 instance) instead of adding a dependency here.
export default defineConfig({
  test: {
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    alias: {
      // Host fixtures use contracts from source; do not require building the whole plugin dependency graph.
      '@dshfiles/jj-integration/api': fileURLToPath(new URL('../jj-integration/src/api.ts', import.meta.url)),
      '@dshfiles/multi-host/api': fileURLToPath(new URL('../multi-host/src/api.ts', import.meta.url)),
      '@dshfiles/vcs-provider-port/workspace-attribution': fileURLToPath(new URL('../vcs-provider-port/src/workspace-attribution.ts', import.meta.url)),
      '@dshfiles/vcs-provider-port': fileURLToPath(new URL('../vcs-provider-port/src/index.ts', import.meta.url)),
      '@deepseek-ai/dsh-client-ui-primitives': fileURLToPath(new URL('../plugin-ui/testing/host-primitives.tsx', import.meta.url)),
      'react-dom/server': fileURLToPath(new URL('../plugin-ui/node_modules/react-dom/server.node.js', import.meta.url)),
    },
  },
})
