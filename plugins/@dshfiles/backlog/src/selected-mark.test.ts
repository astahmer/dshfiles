import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('one selected mark (round ten)', () => {
  it('marks a chosen row with the kit MenuCheckGlyph, never a local 14px CheckIcon', () => {
    for (const file of ['item-pickers.tsx', 'project-picker.tsx', 'backlog-toolbar.tsx']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8')
      expect(source, file).not.toContain('<CheckIcon')
      expect(source, file).toContain('<MenuCheckGlyph />')
    }
  })
})
