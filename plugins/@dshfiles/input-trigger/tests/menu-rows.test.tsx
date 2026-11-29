import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { forwardRef, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { MenuState } from '../src/core/contract.js'
import { MENU_CLOSED } from '../src/core/menu.js'
import { MenuPresentation } from '../src/client/menu-presentation.js'

// The package index pulls icon sets this plugin does not install; the menu needs only these three.
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  MenuSurface: forwardRef<HTMLDivElement, { readonly children?: ReactNode }>((props, ref) => <div ref={ref}>{props.children}</div>),
  ReferenceIconRegular: () => <svg data-reference-icon="" />,
  useAnchoredMaxHeight: () => 400,
}))

const { MenuView, rowAlias } = await import('../src/client/MenuView.js')

// Round 10b: the + menu on a draft drew raw ids as titles ("annotate", "sidebar", lowercase "btw") and only File had
// an icon. Every row reads its title, the id as a muted slash hint, and a glyph (a neutral one where it has none).

const render = (state: MenuState): string =>
  renderToStaticMarkup(
    <MenuView
      menu={createSnapshotStore(state)}
      headers={createSnapshotStore(new Map())}
      onPick={() => undefined}
      onCrumb={() => undefined}
      onHover={() => undefined}
      onDismiss={() => undefined}
      // SAFETY: the menu only looks keys up; an identity translator answers every one.
      t={((key: string) => key) as never}
    />,
  )

const Glyph = () => <svg data-own-glyph="" />
const open = (items: MenuState['groups'][number]['items']): MenuState => ({
  ...MENU_CLOSED,
  open: true,
  hit: { trigger: '/', query: '', quoted: false, position: 'leading', span: { start: 0, end: 1, draftRev: 1 } },
  groups: [{ source: 'dshx-commands', showGroupTitle: false, status: 'ready', items }],
})

describe('/ menu rows (round 10b)', () => {
  it('hints the slash command beside a titled row, and keeps the bare alias outside the / menu', () => {
    expect(rowAlias('/', { name: 'annotate', label: 'Point at UI' })).toBe('/annotate')
    expect(rowAlias('/', { name: 'goal', label: 'Goal' })).toBe('/goal')
    expect(rowAlias('/', { name: 'dsh-plugin-verify' })).toBeUndefined()
    expect(rowAlias('@', { name: 'goal', label: 'Goal' })).toBeUndefined()
    expect(rowAlias('@', { name: 'b:12', label: 'Fix it' })).toBe('b:12')
  })

  it('gives every row a glyph once one row has its own', () => {
    const html = render(
      open([
        { name: 'file', label: 'File', icon: Glyph },
        { name: 'annotate', label: 'Point at UI', description: 'Pick an element' },
      ]),
    )
    expect(html.match(/data-own-glyph/gu)).toHaveLength(1)
    expect(html.match(/data-trigger-fallback-icon/gu)).toHaveLength(1)
    expect(html).toContain('Point at UI')
    expect(html).toContain('/annotate')
  })

  it('draws no glyph seats in a menu whose rows have none', () => {
    expect(render(open([{ name: 'annotate', label: 'Point at UI' }]))).not.toContain('data-trigger-fallback-icon')
  })

  it('titles a Host command without a face in sentence case', () => {
    const rows = MenuPresentation.present('command', [{ name: 'archive', section: 'Commands' }, { name: 'land-thread' }, { name: 'goal', label: 'Goal' }])
    expect(rows.map(row => row.label)).toEqual(['Archive', 'Land thread', 'Goal'])
    expect(MenuPresentation.present('skill', [{ name: 'dsh-plugin-verify' }])[0]?.label).toBeUndefined()
  })
})
