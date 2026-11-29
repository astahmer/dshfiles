import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('switch names', () => {
  it('names every switch for assistive tech, not only through its wrapping label', () => {
    const source = readFileSync(new URL('sync-controls.tsx', import.meta.url), 'utf8')
    const switches = source.match(/<Switch\b[^>]*>/gu) ?? []
    expect(switches.length).toBeGreaterThan(0)
    for (const element of switches) expect(element).toMatch(/aria-label=/u)
  })
})
