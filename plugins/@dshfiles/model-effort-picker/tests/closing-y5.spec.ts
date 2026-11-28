import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the desktop list shows more exists (picker closing, Y5)', () => {
  const picker = readFileSync(new URL('../src/model-effort-picker.tsx', import.meta.url), 'utf8')

  it('is 31rem high, so half a row peeks', () => {
    expect(picker).toContain("'dshx:h-[min(31rem,var(--radix-popover-content-available-height))]")
  })

  it('fades the list over 16 px at the bottom with a mouse', () => {
    expect(picker).toContain('dshx:pointer-fine:[mask-image:linear-gradient(to_bottom,transparent,black_8px,black_calc(100%-16px),transparent)]')
  })
})
