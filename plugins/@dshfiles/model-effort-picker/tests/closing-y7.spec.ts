import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the desktop Use button follows the last control (picker closing, Y7)', () => {
  const details = readFileSync(new URL('../src/model-details.tsx', import.meta.url), 'utf8')

  it('lets the body shrink to its content with a mouse, so Use sits 24 px under it, and at the foot only on overflow', () => {
    expect(details).toContain('dshx:min-h-0 dshx:flex-1 dshx:pointer-fine:flex-initial dshx:overflow-y-auto')
    expect(details).toContain('className="dshx:mt-2 dshx:pointer-fine:mt-4 dshx:flex dshx:min-w-0 dshx:shrink-0 dshx:justify-end" data-model-details-use')
  })
})
