import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Vitest runs each package from its root; jsdom gives import.meta.url a non-file scheme here.
const styles = readFileSync(join(process.cwd(), 'src/styles.css'), 'utf8')
const coarse = styles.slice(styles.indexOf('@media (pointer: coarse)'))

describe('touch targets', () => {
  it('widens kit buttons, toggles and page tabs to a 44px hit area on a coarse pointer only', () => {
    expect(styles).toContain('@media (pointer: coarse)')
    for (const slot of ['button', 'toggle', 'toggle-group-item']) expect(coarse).toContain(`[data-slot='${slot}']`)
    expect(coarse).toContain("[data-slot='tabs-trigger'])::before")
    expect(coarse.match(/inset: min\(0px, calc\(\(100% - 44px\) \/ 2\)\) min\(0px, calc\(\(100% - 44px\) \/ 2\)\);/gu)).toHaveLength(3)
    // Kit controls, page tabs (::before) and the plain dshx-hit-44 class. The rule is base layer: a positioning utility on a control still wins.
    expect(styles.lastIndexOf('@layer base', styles.indexOf('@media (pointer: coarse)'))).toBeGreaterThan(-1)
  })

  it('widens raw buttons inside a plugin root, except those that draw with ::after', () => {
    const rawButton = ".dshx-root button:not([data-slot]):not([class*='after:']):not([data-slot^='conversation.'] *)"
    // The fork's list also holds triggers, switches, checkboxes and radio items (T5.4); the raw button closes it.
    const escaped = rawButton.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    expect(coarse).toMatch(new RegExp(`\\[data-slot='toggle-group-item'\\],[^{]*${escaped}\\s*\\) \\{`, 'u'))
    expect(coarse).toMatch(new RegExp(`\\[data-slot='toggle-group-item'\\],[^{]*${escaped}\\s*\\)::after \\{`, 'u'))
  })

  it('hides keycaps, menu shortcut slots and key legends on a coarse pointer, not keycaps in content (unslop phone 4)', () => {
    const rule = /:where\(([^{]*)\)\s*\{\s*display: none !important;\s*\}/u.exec(coarse)
    expect(rule).not.toBeNull()
    const selectors = rule?.[1] ?? ''
    for (const slot of ['kbd', 'kbd-group', 'key-hint', 'dropdown-menu-shortcut', 'context-menu-shortcut', 'command-shortcut']) {
      expect(selectors).toContain(`[data-slot='${slot}']`)
    }
    expect(selectors).toContain('[data-key-legend]')
    expect(selectors).toContain("[role='menuitem']")
    // A bare `kbd` would also hide keys an assistant wrote in Markdown.
    expect(selectors.split(',').map(part => part.trim())).not.toContain('kbd')
  })

  it('widens switches, checkboxes, radios, slider thumbs and alert-dialog buttons to the 44px hit area too (unslop R11)', () => {
    const list = /\[data-slot='toggle-group-item'\],([^{]*)\)::after \{/u.exec(coarse)?.[1] ?? ''
    for (const slot of ['switch', 'checkbox', 'radio-group-item', 'slider-thumb']) expect(list).toContain(`[data-slot='${slot}']`)
    // A kit Button wrapped as an alert dialog's action or cancel (`asChild`) carries that slot, not `button`.
    for (const slot of ['alert-dialog-action', 'alert-dialog-cancel']) expect(list).toContain(`button[data-slot='${slot}']`)
  })

  it('keeps a segment or toggle-group item 44px wide on a coarse pointer, where a neighbour stops its hit area (unslop R11)', () => {
    const source = (file: string): string => readFileSync(join(process.cwd(), 'src/components/ui', file), 'utf8')
    expect(source('toggle-group.tsx')).toContain('dshx:pointer-coarse:min-w-11')
    expect(source('tabs.tsx')).toContain('dshx:pointer-coarse:min-w-11')
  })

  it('gives menu, select and command rows a 44px row on a coarse pointer', () => {
    for (const slot of ['dropdown-menu-item', 'context-menu-item', 'select-item', 'command-item']) expect(coarse).toContain(`[data-slot='${slot}']`)
    expect(coarse).toContain('min-height: 44px;')
  })
})
