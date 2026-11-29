import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('choice rows (round ten: ToggleGroup, not aria-pressed buttons)', () => {
  it('draws the request status filter as a kit ToggleGroup', () => {
    const source = readFileSync(new URL('request-log.tsx', import.meta.url), 'utf8')
    expect(source).toContain('<ToggleGroup')
    expect(source).not.toMatch(/aria-pressed=\{status === chip.value\}/u)
  })
})
