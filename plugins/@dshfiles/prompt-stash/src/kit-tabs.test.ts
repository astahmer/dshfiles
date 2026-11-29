import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// Unslop round ten: five tab and segment styles across pages; the prompt library restyled the kit's line tabs (no
// padding, 12 px text, a fixed 32 px list). It uses the kit TabsList as is.
it('uses the kit tabs without restyling them', () => {
  const source = readFileSync(new URL('./prompt-stash-action.tsx', import.meta.url), 'utf8')
  expect(source).toContain('<TabsList variant="line" aria-label="Prompt source">')
  expect(source).not.toMatch(/<TabsTrigger[^>]*className=/u)
})
