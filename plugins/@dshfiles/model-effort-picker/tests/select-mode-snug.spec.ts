import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('a long name stays snug in select mode (council picker round 7, W4)', () => {
  const row = readFileSync(new URL('../src/model-row.tsx', import.meta.url), 'utf8')
  const fit = readFileSync(new URL('../src/snug-fit.ts', import.meta.url), 'utf8')

  it('refits when select mode narrows the row, watching the name itself too', () => {
    expect(row).toContain('}, [parts.tail, name, props.selectSeveral])')
    expect(row).toContain('return watchSnugHead(head, [row, parent])')
  })

  it("measures with a hidden span in the head's own computed font, not a canvas", () => {
    expect(fit).toMatch(/const style = getComputedStyle\(head\)\s+const font = \{\s+font: style\.font/u)
    expect(fit).not.toContain("getContext('2d')")
  })

  it("keeps the ruler outside the name, so the name's text stays the model's", () => {
    expect(fit).toContain('document.body.append(rulerBox)')
  })

  it('keeps the ruler in a contained box, so measuring lays out the ruler and not the page (2026-12-01)', () => {
    expect(fit).toContain("contain: 'strict'")
  })
})
