import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FallbackReveal } from '../src/fallbacks-section.js'

describe('opening Fallbacks shows the whole editor (council picker round 6 V2, round 7 W2, round 8 X1)', () => {
  it('stays when the Add fallback / Reset row already shows', () => {
    expect(FallbackReveal.plan({ scrollTop: 40, maxScroll: 400, below: -6, boundaries: [100, 220] })).toBe(40)
  })

  it('scrolls the least amount that shows it, landing a row or heading boundary 12 px under the line', () => {
    // 30 px needed: the boundary at 44 snaps to 32, the least that shows it.
    expect(FallbackReveal.plan({ scrollTop: 0, maxScroll: 400, below: 30, boundaries: [44, 100, 220] })).toBe(32)
  })

  it('never adds room: at most the end of the body', () => {
    expect(FallbackReveal.plan({ scrollTop: 0, maxScroll: 50, below: 40, boundaries: [100, 220] })).toBe(40)
  })

  it('ends the no-route Add fallback on the right rail, as the chevron it replaces did', () => {
    const source = readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')
    expect(source).toContain('dshx:pointer-coarse:h-11 dshx:mr-1.75 dshx:pointer-coarse:mr-1.5')
  })
})
