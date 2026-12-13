import { Context, Effect, Layer } from 'effect'
import type { BundledLanguage, Highlighter, ThemedToken } from 'shiki'
import { CodeBlocks, type CodeBlock } from './code-blocks.js'

export const CodeHighlightLimits = {
  /** Code characters coloured per page: tokenizing is synchronous Host work. */
  maxCodeCharacters: 40_000,
  /** The highlighted page stays under the preview renderer's document cap (700 000 characters). */
  maxPageBytes: 640 * 1024,
  maxLineLength: 2_000,
  /** Shiki's default: the first line of a cold grammar compiles its patterns and can take far longer than the rest. */
  lineTimeLimitMs: 500,
} as const

/** Every token colour is a `--shiki-token-*` variable the card's theme stylesheet defines. */
const THEME = 'dsh-html-render'
const VARIABLE_PREFIX = '--shiki-'
const PLAIN_COLOR = `var(${VARIABLE_PREFIX}foreground)`

const utf8 = new TextEncoder()
const byteLength = (text: string): number => utf8.encode(text).byteLength

const escapeText = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const FONT_STYLES = [
  [1, 'font-style:italic'],
  [2, 'font-weight:bold'],
  [4, 'text-decoration:underline'],
] as const

const styleOf = (token: ThemedToken): string => {
  const styles: string[] = token.color === undefined || token.color === PLAIN_COLOR ? [] : [`color:${token.color}`]
  const fontStyle = token.fontStyle ?? 0
  if (fontStyle > 0) styles.push(...FONT_STYLES.filter(([bit]) => (fontStyle & bit) !== 0).map(([, style]) => style))
  return styles.join(';')
}

const renderToken = (token: ThemedToken): string => {
  const style = token.content.trim() === '' ? '' : styleOf(token)
  return style === '' ? escapeText(token.content) : `<span style="${style}">${escapeText(token.content)}</span>`
}

/** Shiki and its grammars load on the first page that needs them, so an unused plugin costs the Host nothing. */
const loadShiki = async () => {
  const { bundledLanguages, createCssVariablesTheme, createHighlighter } = await import('shiki')
  const highlighter = await createHighlighter({ themes: [createCssVariablesTheme({ name: THEME, variablePrefix: VARIABLE_PREFIX })], langs: [] })
  const isBundled = (language: string): language is BundledLanguage => Object.hasOwn(bundledLanguages, language)
  return { highlighter, isBundled }
}

const renderBlock = async (highlighter: Highlighter, language: BundledLanguage, code: string): Promise<string> => {
  await highlighter.loadLanguage(language)
  const { tokens } = highlighter.codeToTokens(code, {
    lang: language,
    theme: THEME,
    tokenizeMaxLineLength: CodeHighlightLimits.maxLineLength,
    tokenizeTimeLimit: CodeHighlightLimits.lineTimeLimitMs,
  })
  return tokens.map(line => line.map(renderToken).join('')).join('\n')
}

const make = () => {
  let loading: ReturnType<typeof loadShiki> | undefined
  const shiki = () => {
    loading ??= loadShiki().catch((cause: unknown) => {
      loading = undefined
      throw cause
    })
    return loading
  }

  /** The page with its named code blocks coloured; a block over a limit or in an unknown language stays as written. */
  const highlightPage = async (html: string): Promise<string> => {
    const blocks: readonly CodeBlock[] = CodeBlocks.find(html)
    if (blocks.length === 0) return html
    const { highlighter, isBundled } = await shiki()
    let bytes = byteLength(html)
    let characters = 0
    let copied = 0
    let output = ''
    for (const block of blocks) {
      if (!isBundled(block.language) || characters + block.code.length > CodeHighlightLimits.maxCodeCharacters) continue
      characters += block.code.length
      const markup = await renderBlock(highlighter, block.language, block.code)
      const grown = bytes + byteLength(markup) - byteLength(html.slice(block.start, block.end))
      if (grown > CodeHighlightLimits.maxPageBytes) continue
      bytes = grown
      output += html.slice(copied, block.start) + markup
      copied = block.end
    }
    return output + html.slice(copied)
  }

  const dispose = async (): Promise<void> => {
    const loaded = await loading?.catch(() => undefined)
    loaded?.highlighter.dispose()
  }

  return { highlightPage, dispose }
}

export class CodeHighlighter extends Context.Service<CodeHighlighter, { readonly highlightPage: (html: string) => Effect.Effect<string> }>()(
  '@dshfiles/html-render/CodeHighlighter',
) {
  /** Colouring is a nicety: when it fails the page publishes as written. */
  static readonly layer = Layer.effect(
    CodeHighlighter,
    Effect.gen(function* () {
      const highlighter = yield* Effect.acquireRelease(Effect.sync(make), acquired => Effect.promise(acquired.dispose))
      return CodeHighlighter.of({
        highlightPage: html =>
          Effect.tryPromise(() => highlighter.highlightPage(html)).pipe(
            Effect.catch(error =>
              Effect.logWarning('html-render: code highlighting failed; the page is published without colours', error).pipe(Effect.as(html)),
            ),
          ),
      })
    }),
  )
}
