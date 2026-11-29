import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the fallback policy value reads in ink (picker closing, Y1)', () => {
  it('sets the select trigger in the foreground colour', () => {
    const source = readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')
    expect(source).toMatch(
      /className="dshx:h-7 dshx:gap-1 dshx:px-2 dshx:text-xs dshx:text-foreground dshx:pointer-coarse:h-11!"\s+data-model-fallback-policy-select/u,
    )
  })
})
