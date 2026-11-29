import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Add fallback and Reset share one weight (picker closing, Y2)', () => {
  it('draws Reset to default chain at 400, as Add fallback', () => {
    const source = readFileSync(new URL('../src/fallbacks-section.tsx', import.meta.url), 'utf8')
    expect(source).toMatch(
      /className="dshx:h-7 dshx:shrink-0 dshx:px-2 dshx:text-xs dshx:font-normal dshx:text-muted-foreground dshx:pointer-coarse:h-11"\s+data-model-fallback-reset/u,
    )
  })
})
