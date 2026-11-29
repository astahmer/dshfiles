import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const panel = readFileSync(new URL('panel.tsx', import.meta.url), 'utf8')
const groupClass = (name: string): string => new RegExp(`className="([^"]*)" data-usage-filter-group="${name}"`, 'u').exec(panel)?.[1] ?? ''

describe('Usage filter row on a phone (round ten 10b)', () => {
  it('wraps both filter groups inside the pane, never running Purpose off the right edge', () => {
    for (const name of ['range', 'view']) {
      const classes = groupClass(name).split(' ')
      expect(classes, name).toContain('dshx:flex-wrap')
      expect(classes, name).toContain('dshx:min-w-0')
      expect(classes, name).toContain('dshx:max-w-full')
      expect(classes, name).not.toContain('dshx:shrink-0')
    }
  })
})
