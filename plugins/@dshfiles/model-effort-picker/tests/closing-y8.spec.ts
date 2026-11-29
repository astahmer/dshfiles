import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('with no route the touch line says what a fallback is for (picker closing, Y8)', () => {
  const source = readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')

  it('says "Add a backup to try if this model fails." and keeps the ordering sentence for a chain', () => {
    expect(source).toContain('Add a backup to try if this model fails.')
    expect(source.match(/If this model fails, DSH tries these in order\./gu)).toHaveLength(1)
  })
})
