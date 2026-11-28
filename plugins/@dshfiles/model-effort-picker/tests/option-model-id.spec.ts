import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('each picker option carries its model id (council picker round 8, X10)', () => {
  it('marks the option with data-model-id, so scripts never read the visible name', () => {
    const row = readFileSync(new URL('../src/model-row.tsx', import.meta.url), 'utf8')
    expect(row).toMatch(/data-model-picker-option[\s\S]{0,200}data-model-id=\{props\.model\.id\}/u)
  })
})
