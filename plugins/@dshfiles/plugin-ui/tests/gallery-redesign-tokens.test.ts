import { describe, expect, it } from 'vitest'
import { AppearanceModel, DEFAULT_APPEARANCE, RUNTIME_DARK_SELECTOR, RUNTIME_LIGHT_SELECTOR } from '../src/theme/appearance.ts'
import { DRACULA_THEME } from '../src/theme/dracula.ts'
import { GALLERY_THEMES } from '../src/theme/gallery.ts'
import { PaletteMath, type Oklch, type Scheme } from '../src/theme/palette.ts'
import { ThemeDefinitionModel } from '../src/theme/theme-definition.ts'

const hex = PaletteMath.hexToOklch
const cr = PaletteMath.contrastRatio
const schemes = ['light', 'dark'] as const satisfies readonly Scheme[]
const hueGap = (a: number, b: number): number => Math.min(Math.abs(a - b), 360 - Math.abs(a - b))
/** Paint a translucent colour over an opaque one in OKLab; close enough for a 5% chip fill. */
const over = (under: Oklch, top: Oklch): Oklch => {
  const a = top.alpha ?? 1
  const lab = (c: Oklch) => [c.l, c.c * Math.cos((c.h * Math.PI) / 180), c.c * Math.sin((c.h * Math.PI) / 180)] as const
  const [l1, a1, b1] = lab(under)
  const [l2, a2, b2] = lab(top)
  const [l, x, y] = [l1 + (l2 - l1) * a, a1 + (a2 - a1) * a, b1 + (b2 - b1) * a]
  return { l, c: Math.hypot(x, y), h: ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360 }
}
/** The value one declaration takes inside the block a selector opens. */
const declared = (css: string, selector: string, name: string): string | undefined =>
  css
    .split('\n}')
    .filter(rule => rule.trim().startsWith(`${selector} {`))
    .flatMap(rule => [...rule.matchAll(new RegExp(`^\\s*${name}: ([^;]+);`, 'gmu'))].map(match => match[1]))
    .at(-1)

const cases = GALLERY_THEMES.flatMap(theme =>
  schemes.flatMap(scheme => (theme[scheme] === undefined ? [] : [{ theme, scheme, name: `${theme.id} ${scheme}` }])),
)

const pinned = [DRACULA_THEME, ...GALLERY_THEMES].flatMap(theme =>
  schemes.flatMap(scheme => (theme[scheme] === undefined ? [] : [{ theme, scheme, name: `${theme.id} ${scheme}` }])),
)

describe("the user's bubble in a pinned theme", () => {
  it.each(pinned)('$name: sits a step off its page in the page hue, and its text reads', ({ theme, scheme }) => {
    const colours = theme[scheme]!.colours
    const bg = hex(colours.bg)
    const fill = ThemeDefinitionModel.promptFillOf(colours)
    const selector = scheme === 'light' ? RUNTIME_LIGHT_SELECTOR : RUNTIME_DARK_SELECTOR
    const css =
      theme.id === DRACULA_THEME.id
        ? AppearanceModel.runtimeThemeCss({ ...DEFAULT_APPEARANCE, preset: 'dracula' })
        : AppearanceModel.runtimeThemeCss({ ...DEFAULT_APPEARANCE, customTheme: theme.id })
    expect(declared(css, selector, '--dshx-prompt-fill')).toBe(PaletteMath.toCss(fill))
    // Lighter than the page in dark, darker in light: never a hole in the page (Dracula's was).
    expect(scheme === 'dark' ? fill.l > bg.l : fill.l < bg.l, 'a step off the page, the right way').toBe(true)
    if (bg.c >= 0.006) expect(hueGap(fill.h, bg.h), 'page hue').toBeLessThan(2)
    for (const role of ['text', 'muted', 'accent'] as const) expect(cr(hex(colours[role]), fill), role).toBeGreaterThanOrEqual(4.5)
    expect(cr(hex(colours.faint), fill), 'faint').toBeGreaterThanOrEqual(Math.min(4.5, cr(hex(colours.faint), bg)) - 0.1)
  })
})

describe('the redesign tokens over every gallery theme', () => {
  it.each(cases)('$name: generated edges, chips, segments and fills hold their contrast on the pinned colours', ({ theme, scheme }) => {
    const colours = theme[scheme]!.colours
    const g = PaletteMath.palette({ ...ThemeDefinitionModel.baseInput(theme, scheme), scheme })
    const [bg, panel, raised, muted, text] = [colours.bg, colours.panel, colours.raised, colours.muted, colours.text].map(hex) as [
      Oklch,
      Oklch,
      Oklch,
      Oklch,
      Oklch,
    ]
    const selected = hex(colours.selected)
    const wash = { l: g.selectedWash.l, c: Math.min(selected.c, 0.03), h: selected.h }
    for (const surface of [bg, panel, raised]) expect(cr(g.fieldBorder, surface), 'field edge').toBeGreaterThanOrEqual(3)
    expect(cr(g.selectedEdge, wash), 'selected edge on its wash').toBeGreaterThanOrEqual(3)
    expect(cr(muted, wash), 'secondary text on a selected row').toBeGreaterThanOrEqual(4.5)
    for (const surface of [bg, panel]) expect(cr(muted, over(surface, g.triggerFill)), 'secondary text on a filled chip').toBeGreaterThanOrEqual(4.5)
    expect(cr(bg, g.primaryFill), 'primary button label').toBeGreaterThanOrEqual(4.5)
    expect(cr(text, g.segmentThumb), 'text on the selected segment').toBeGreaterThanOrEqual(4.5)
  })

  it.each(cases)('$name: its accent never reads as a status: 40° or more from its error, warning and success hues', ({ theme, scheme }) => {
    const colours = theme[scheme]!.colours
    const accent = hex(colours.accent)
    for (const status of ['danger', 'warning', 'success'] as const) expect(hueGap(accent.h, hex(colours[status]).h), status).toBeGreaterThanOrEqual(40)
  })

  it.each(cases)('$name: generates from its own scheme, and tints its selected rows in its own hue', ({ theme, scheme }) => {
    const colours = theme[scheme]!.colours
    const css = AppearanceModel.runtimeThemeCss({ ...DEFAULT_APPEARANCE, customTheme: theme.id })
    const selector = scheme === 'light' ? RUNTIME_LIGHT_SELECTOR : RUNTIME_DARK_SELECTOR
    // Halftone and Plotter Tide paint a warm light scheme under a cool dark one: its primary fill follows the light hue.
    const own = PaletteMath.palette({ ...ThemeDefinitionModel.baseInput(theme, scheme), scheme })
    expect(declared(css, selector, '--dshx-primary-fill')).toBe(PaletteMath.toCss(own.primaryFill))
    expect(declared(css, selector, '--dshx-field-border')).toBe(PaletteMath.toCss(own.fieldBorder))
    const bg = hex(colours.bg)
    if (bg.c >= 0.006) expect(hueGap(ThemeDefinitionModel.baseInput(theme, scheme).hue, bg.h), 'generator hue').toBeLessThan(2)
    const wash = declared(css, selector, '--dshx-selected-wash')
    expect(wash, 'a pinned selected wash').toBeDefined()
    const selected = hex(colours.selected)
    expect(wash).toBe(PaletteMath.toCss({ l: own.selectedWash.l, c: Math.min(selected.c, 0.03), h: selected.h }))
  })
})
