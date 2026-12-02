import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SnugHead } from '../src/picker-atoms.js'

describe('the long-name head ends at its ellipsis (council picker round 6, V12)', () => {
  const measure = (text: string): number => text.length * 7

  it('shrinks a cut head to the width of the characters it keeps and the ellipsis, with nothing left after', () => {
    // 80 px of room: "abcdefghij…" would be 77, "abcdefghijk…" 84; the head draws 77 px, plus 1 px of slack (round 7 W4).
    expect(SnugHead.width({ text: 'abcdefghijklmnop', room: 80, measure })).toBe(78)
  })

  it('leaves a head that fits alone', () => {
    expect(SnugHead.width({ text: 'abc', room: 80, measure })).toBeUndefined()
  })

  // 2026-12-01: each measure forced a page layout (~100 ms on a long thread); one character at a time cost 2–3 s a row.
  it('finds the cut in a logarithmic number of measures, with the result a one-by-one scan gives', () => {
    const text = 'claude-opus-4-1-20250805-with-a-very-long-account-suffix'
    for (const room of [7, 50, 80, 133, 250, 390]) {
      let calls = 0
      const counted = (value: string): number => {
        calls += 1
        return measure(value)
      }
      const scan = [...Array(text.length).keys()].reverse().find(keep => keep > 0 && measure(`${text.slice(0, keep)}…`) <= room)
      expect(SnugHead.width({ text, room, measure: counted })).toBe(scan === undefined ? undefined : measure(`${text.slice(0, scan)}…`) + 1)
      expect(calls).toBeLessThanOrEqual(1 + Math.ceil(Math.log2(text.length)))
    }
  })

  it('keeps the long-name tooltip inside the list pane', () => {
    expect(readFileSync(new URL('../src/model-effort-picker.tsx', import.meta.url), 'utf8')).toMatch(/aria-label="Choose a model"\s+data-tooltip-boundary/u)
    expect(readFileSync(new URL('../src/picker-atoms.tsx', import.meta.url), 'utf8')).toContain(
      '{...(boundary === null ? {} : { collisionBoundary: boundary })}',
    )
  })
})
