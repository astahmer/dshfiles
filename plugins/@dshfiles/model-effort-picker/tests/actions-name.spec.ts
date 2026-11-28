import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the fallback Actions button names its route (council picker round 8, X7)', () => {
  it('reads "Actions for fallback 1: gpt-6-luna on Command Code 2"', () => {
    const source = readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')
    expect(source).toContain('aria-label={`Actions for fallback ${String(index + 1)}: ${row.model} on ${row.account}`}')
  })
})
