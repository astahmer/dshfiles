import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (file: string): string => readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')

// Round ten: one selected-item mark, the kit's MenuCheckGlyph in a trailing seat every row keeps (DESIGN.md › Menus).
describe('selected marks follow the kit', () => {
  it('marks the current footer page with the kit check in a reserved seat, not an ml-auto check on the current row only', () => {
    const shell = read('sidebar-shell.tsx')
    expect(shell).toContain('{current ? <MenuCheckGlyph /> : null}')
    expect(shell).not.toContain('{current ? <CheckIcon className="dshx:ml-auto dshx:size-4" aria-hidden="true" /> : null}')
  })

  it('cues an edited preset pill with a pencil, not an indigo dot that reads as a selection', () => {
    const presets = read('filter-presets.tsx')
    expect(presets).toContain('data-preset-edited=""')
    expect(presets).not.toContain('dshx:rounded-full dshx:bg-primary')
  })

  it('draws a status chip\'s on check in the kit\'s control-on ink', () => {
    expect(read('list-filter-panel.tsx')).toContain('dshx:size-3 dshx:text-control-on')
  })
})
