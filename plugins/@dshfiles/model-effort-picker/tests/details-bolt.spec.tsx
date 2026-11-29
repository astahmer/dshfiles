import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Fast mode on shows the bolt after the details title (council picker round 8, X9)', () => {
  it('draws a 14 px ink bolt after the title, named for assistive tech, from the route the picker knows is fast', () => {
    const details = readFileSync(new URL('../src/model-details.tsx', import.meta.url), 'utf8')
    expect(details).toMatch(
      /props\.fastOn === true \? \(\s*<ZapIcon\s+aria-label="Fast mode on"\s+className="dshx:mt-0\.5 dshx:size-3\.5 dshx:shrink-0 dshx:text-foreground"\s+data-model-details-fast-on\s+role="img"/u,
    )
    const picker = readFileSync(new URL('../src/model-effort-picker.tsx', import.meta.url), 'utf8')
    expect(picker).toMatch(/fastOn=\{\s*inspectedRoute !== null &&\s*knownFast\.get\(/u)
  })
})
