import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { environment: 'jsdom', env: { TZ: 'Europe/Paris' }, include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'] },
})
