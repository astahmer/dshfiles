import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe("Remove's keyboard ring is destructive (council picker round 8, X8)", () => {
  it('rings Remove in its own text colour, not the accent', () => {
    const source = readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')
    expect(source).toContain(
      "const REMOVE_ITEM = 'dshx:focus-visible:outline-2 dshx:focus-visible:-outline-offset-2 dshx:focus-visible:outline-solid dshx:focus-visible:outline-current!'",
    )
    expect(source).toContain('<DropdownMenuItem className={REMOVE_ITEM} onSelect={() => removeAt(index)} variant="destructive">')
  })
})
