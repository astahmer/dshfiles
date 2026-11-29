import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Projects inside the Backlog page frame (round ten)', () => {
  it('draws no centred frame or inset of its own inside the page lane', () => {
    const view = readFileSync(new URL('projects-view.tsx', import.meta.url), 'utf8')
    expect(view).not.toContain('dshx:mx-auto')
    expect(view).not.toContain('dshx:max-w-6xl')
  })
})
