import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the desktop details header sits on the account columns (council picker round 8, X3)', () => {
  const details = readFileSync(new URL('../src/model-details.tsx', import.meta.url), 'utf8')

  it('centres a 20 px Back on the account dots and starts the mark 1 px after it, on the account-name column', () => {
    expect(details).toContain('dshx:pointer-fine:-mt-0.5 dshx:pointer-fine:ml-0.5 dshx:pointer-fine:-mr-1.25 dshx:pointer-fine:size-5')
  })

  it('keeps 24 px between the header and the first section with a mouse', () => {
    expect(details).toContain('dshx:pt-2 dshx:pb-2 dshx:pointer-fine:pt-3')
  })
})
