import { ThemeCss } from '@dshfiles/plugin-ui/theme/css'
import { PaletteMath, WARM_STONE } from '@dshfiles/plugin-ui/theme/palette'
import type { HtmlPageTheme } from './html-page.js'

/**
 * Applied as the first element of the page's head. The iframe's `sandbox="allow-scripts"` (no same-origin) is the
 * isolation boundary; this policy adds "no network": every fetch, external script, stylesheet, font, frame and form
 * target is refused, and only inline code and data/blob images run.
 */
export const HTML_PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'"

/** Elements that could redirect the frame, rebase its URLs or loosen its policy. */
const STRIPPED_SELECTOR = 'base, meta[http-equiv]'

const themeTokenNames = ['bg', 'surface', 'fg', 'muted', 'border', 'accent', 'success', 'warning', 'danger', 'font', 'mono-font'] as const
type ThemeTokenName = (typeof themeTokenNames)[number]
export type ColorScheme = 'light' | 'dark'

/** The `--shiki-token-*` variables the highlighted code blocks of a page read. */
const syntaxTokenNames = [
  'comment',
  'punctuation',
  'constant',
  'keyword',
  'parameter',
  'function',
  'string',
  'string-expression',
  'link',
  'inserted',
  'deleted',
  'changed',
] as const
type SyntaxTokenName = (typeof syntaxTokenNames)[number]
export type SyntaxTokens = Readonly<Record<SyntaxTokenName, string>>
export type ThemeTokens = Readonly<Record<ThemeTokenName, string>> & { readonly syntax: SyntaxTokens }

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
const SANS = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif"

const generatedSyntax = (scheme: ColorScheme) => {
  const palette = PaletteMath.palette({ ...WARM_STONE, scheme })
  const roles = ThemeCss.syntaxColors(palette)
  const standalone = PaletteMath.standaloneColours(scheme)
  return {
    comment: PaletteMath.toCss(ThemeCss.commentColor(palette)),
    punctuation: standalone.muted,
    constant: PaletteMath.toCss(roles.constant),
    keyword: PaletteMath.toCss(roles.keyword),
    parameter: PaletteMath.toCss(roles.parameter),
    function: PaletteMath.toCss(roles.function),
    string: PaletteMath.toCss(roles.string),
    'string-expression': PaletteMath.toCss(roles.string),
    link: standalone.accent,
    inserted: standalone.success,
    deleted: standalone.danger,
    changed: standalone.warning,
  } satisfies SyntaxTokens
}

/** A pinned theme, or a Host token the page cannot read: the generated default palette (DESIGN.md › Colors). */
const generatedTokens = (scheme: ColorScheme) => {
  const colours = PaletteMath.standaloneColours(scheme)
  return {
    bg: colours.bg,
    surface: colours.panel,
    fg: colours.text,
    muted: colours.muted,
    border: colours.line,
    accent: colours.accent,
    success: colours.success,
    warning: colours.warning,
    danger: colours.danger,
    font: SANS,
    'mono-font': MONO,
    syntax: generatedSyntax(scheme),
  } satisfies ThemeTokens
}

const fallbackTokens = {
  light: generatedTokens('light'),
  dark: generatedTokens('dark'),
} satisfies Readonly<Record<ColorScheme, ThemeTokens>>

/** Host `--dsw-*` tokens each page variable reads, first match wins. */
const HOST_TOKEN_SOURCES = {
  bg: ['--dsw-alias-bg-base'],
  surface: ['--dsw-alias-bg-layer-1'],
  fg: ['--dsw-alias-label-primary'],
  muted: ['--dsw-alias-label-secondary'],
  border: ['--dsw-alias-border-l2'],
  accent: ['--dsw-alias-state-business-primary', '--dsw-alias-brand-primary'],
  success: ['--dsw-alias-state-success-primary'],
  warning: ['--dsw-alias-state-warn-primary'],
  danger: ['--dsw-alias-state-error-primary'],
  font: ['--dsw-font-family'],
  'mono-font': ['--dsw-font-family-mono'],
} satisfies Readonly<Record<ThemeTokenName, readonly string[]>>

/** A token value crosses into the page's stylesheet, so it may not close the declaration or the style element. */
const SAFE_TOKEN_VALUE = /^[^;{}<>\\]{1,200}$/

/** The DSH theme as page variables: `auto` reads the live Host tokens, a pinned theme uses its fixed palette. */
interface ThemeInput {
  readonly theme: HtmlPageTheme
  readonly hostScheme: ColorScheme
  readonly readHostToken: (name: string) => string
}

interface ResolvedTheme {
  readonly scheme: ColorScheme
  readonly tokens: ThemeTokens
}

const hostSyntax = (readHostToken: ThemeInput['readHostToken'], fallback: SyntaxTokens): SyntaxTokens => {
  const entries = syntaxTokenNames.map(name => {
    const value = readHostToken(`--shiki-token-${name}`).trim()
    return [name, SAFE_TOKEN_VALUE.test(value) ? value : fallback[name]] as const
  })
  // SAFETY: built from every name of syntaxTokenNames.
  return Object.fromEntries(entries) as SyntaxTokens
}

const resolveThemeTokens = (input: ThemeInput): ResolvedTheme => {
  if (input.theme !== 'auto') return { scheme: input.theme, tokens: fallbackTokens[input.theme] }
  const fallback = fallbackTokens[input.hostScheme]
  const token = (name: ThemeTokenName): string =>
    HOST_TOKEN_SOURCES[name].map(source => input.readHostToken(source).trim()).find(value => SAFE_TOKEN_VALUE.test(value)) ?? fallback[name]
  return {
    scheme: input.hostScheme,
    tokens: {
      bg: token('bg'),
      surface: token('surface'),
      fg: token('fg'),
      muted: token('muted'),
      border: token('border'),
      accent: token('accent'),
      success: token('success'),
      warning: token('warning'),
      danger: token('danger'),
      font: token('font'),
      'mono-font': token('mono-font'),
      syntax: hostSyntax(input.readHostToken, fallback.syntax),
    },
  }
}

const themeStylesheet = (scheme: ColorScheme, tokens: ThemeTokens): string =>
  [
    `:root{color-scheme:${scheme};${themeTokenNames.map(name => `--dsh-${name}:${tokens[name]};`).join('')}}`,
    `:root{--shiki-foreground:inherit;${syntaxTokenNames.map(name => `--shiki-token-${name}:${tokens.syntax[name]};`).join('')}}`,
    ':where(html){background:var(--dsh-bg);color:var(--dsh-fg);font-family:var(--dsh-font);font-size:14px;line-height:1.5}',
    ':where(body){margin:12px}',
    ':where(code,pre,kbd,samp){font-family:var(--dsh-mono-font)}',
    ':where(a){color:var(--dsh-accent)}',
  ].join('\n')

/**
 * The page the sandboxed frame loads: the agent's markup re-serialized with the policy, charset and theme first in
 * its head. Parsing runs no script; any `<base>` or `http-equiv` meta the markup carried is dropped.
 */
const buildDocument = (input: { readonly html: string; readonly scheme: ColorScheme; readonly tokens: ThemeTokens }): string => {
  const page = new DOMParser().parseFromString(input.html, 'text/html')
  for (const element of Array.from(page.querySelectorAll(STRIPPED_SELECTOR))) element.remove()
  const policy = page.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', HTML_PAGE_CSP)
  const charset = page.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  const theme = page.createElement('style')
  theme.setAttribute('data-dsh-theme', '')
  theme.textContent = themeStylesheet(input.scheme, input.tokens)
  page.head.prepend(policy, charset, theme)
  return `<!doctype html>\n${page.documentElement.outerHTML}`
}

const escapeAttribute = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

const LEADING_DOCTYPE = /^\s*<!doctype[^>]*>/i

/**
 * The same policy, charset and theme for a Host renderer with no DOMParser (html_render_screenshot): prepended as text
 * after one standards-mode doctype. A second CSP the markup carries can only narrow this one; the renderer adds its own
 * network isolation.
 */
const buildStaticDocument = (input: { readonly html: string; readonly scheme: ColorScheme; readonly tokens: ThemeTokens }): string =>
  [
    '<!doctype html>',
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(HTML_PAGE_CSP)}"><meta charset="utf-8">`,
    `<style data-dsh-theme>${themeStylesheet(input.scheme, input.tokens)}</style>`,
    input.html.replace(LEADING_DOCTYPE, ''),
  ].join('\n')

const escapeText = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

/**
 * A standalone tab for "Open in new tab". A blob URL inherits the DSH origin, so the page never runs as that
 * document: the tab is a script-free shell whose only child is the same sandboxed frame the card uses.
 */
const buildStandalonePage = (input: { readonly title: string; readonly document: string; readonly scheme: ColorScheme; readonly background: string }): string =>
  [
    '<!doctype html>',
    `<html><head><meta http-equiv="Content-Security-Policy" content="${escapeAttribute(HTML_PAGE_CSP)}"><meta charset="utf-8">`,
    `<title>${escapeText(input.title)}</title>`,
    `<style>html,body{margin:0;height:100%;color-scheme:${input.scheme};background:${input.background}}iframe{border:0;width:100%;height:100%;display:block}</style>`,
    `</head><body><iframe sandbox="allow-scripts" title="${escapeAttribute(input.title)}" srcdoc="${escapeAttribute(input.document)}"></iframe></body></html>`,
  ].join('')

export class SandboxedDocument {
  static readonly fallbackTokens = fallbackTokens
  static readonly resolveTheme = resolveThemeTokens
  static readonly build = buildDocument
  static readonly buildStatic = buildStaticDocument
  static readonly standalone = buildStandalonePage
}
