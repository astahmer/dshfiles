import { defineConfig } from '@dshfiles/dshx'

export default defineConfig({
  name: '@dshfiles/agent-loop',
  host: { dshxRuntime: 'snapshot', entry: 'src/host.ts' },
  modules: { 'codex-partial-answer': 'src/codex-partial-answer.ts' },
  build: { sourcemap: true, minify: false },
})
