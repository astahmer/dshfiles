import { expect, it } from 'vitest'
import { MenuPresentation } from '../src/client/menu-presentation.js'

// Round ten, `/` menu: an "Add" group held Goal, Plan and Feedback, which add nothing, and Compact's ring glyph read
// as a loading spinner.

const nativeRows = [
  { name: 'file', label: 'File', section: 'Add' },
  { name: 'goal', label: 'Goal', section: 'Add' },
  { name: 'plan', label: 'Plan', section: 'Add' },
  { name: 'compact', label: 'Compact', section: 'Commands', icon: 'file' as const },
  { name: 'export', label: 'Export', section: 'Commands' },
]

it('shows the Host command rows as one Commands group, in the Host order', () => {
  const rows = MenuPresentation.present('command', nativeRows)
  expect(rows.map(row => [row.name, row.section])).toEqual([
    ['file', 'Commands'],
    ['goal', 'Commands'],
    ['plan', 'Commands'],
    ['compact', 'Commands'],
    ['export', 'Commands'],
  ])
})

it('draws Compact with its own glyph, not the ring', () => {
  const compact = MenuPresentation.present('command', nativeRows).find(row => row.name === 'compact')
  expect(typeof compact?.icon).toBe('function')
})

it('leaves other sources and a ranked (unsectioned) answer as they are', () => {
  const other = [{ name: 'btw', section: 'Add' }]
  expect(MenuPresentation.present('btw', other)).toBe(other)
  const ranked = [
    { name: 'goal', label: 'Goal' },
    { name: 'plan', label: 'Plan' },
  ]
  expect(MenuPresentation.present('command', ranked)).toEqual(ranked)
})
