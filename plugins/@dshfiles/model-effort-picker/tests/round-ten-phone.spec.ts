import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Unslop round ten, phone model picker: an unexplained "Select" beside the search, a check and a chevron competing on
// the rows, and the composer chip cut to "gpt-6-lu…" with free space beside it.
const source = (name: string): string => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8')

describe('the phone model picker (round ten)', () => {
  it('names the mode control by what it does', () => {
    expect(source('locales.ts')).toContain("selectSeveral: 'Select several',")
    expect(source('model-effort-picker.tsx')).toContain("{several ? t('cancel') : t('selectSeveral')}")
  })

  it('draws the details button as ⓘ on touch, the chevron only for a pointer', () => {
    const row = source('model-row.tsx')
    expect(row).toContain('className="dshx:size-3.5 dshx:pointer-coarse:hidden"')
    expect(row).toMatch(/<InfoIcon [^>]*dshx:hidden dshx:size-4 dshx:pointer-coarse:block/u)
  })

  it('lets a narrow composer row, not a fixed guess, decide where the model name truncates', () => {
    const picker = source('model-effort-picker.tsx')
    const names = picker.match(/className="[^"]*" *\n? *data-model-picker-text/gu) ?? []
    expect(names).toHaveLength(2)
    for (const name of names) expect(name).toContain('dshx:@max-[31rem]:max-w-56')
  })
})
