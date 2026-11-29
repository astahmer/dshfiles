import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const settingsTab = readFileSync(fileURLToPath(new URL('./settings-tab.tsx', import.meta.url)), 'utf8')

test('a choice between two values is the kit segmented control, not two buttons with a black one', () => {
  expect(settingsTab).toContain('<ToggleGroup')
  expect(settingsTab).not.toMatch(/variant=\{[^}]*\? 'default' : 'outline'\}/u)
  expect(settingsTab).not.toMatch(/variant=\{[^}]*\? 'outline' : 'default'\}/u)
})

describe('Settings › Thread list on a phone (round ten R9)', () => {
  test('stacks every row\'s label over its control under 28rem instead of an ~80px label beside a cut control', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('./settings-tab.tsx', import.meta.url), 'utf8')
    expect(source).not.toMatch(/<Field orientation="horizontal" className="dshx:items-(?:center|start)">/u)
    expect(source).toContain("const ROW = 'dshx:items-center dshx:@max-pane-narrow:flex-col dshx:@max-pane-narrow:items-stretch'")
    expect(source.match(/<Field orientation="horizontal" className=\{ROW(?:_TOP)?\}>/gu)?.length).toBe(5)
  })
})
