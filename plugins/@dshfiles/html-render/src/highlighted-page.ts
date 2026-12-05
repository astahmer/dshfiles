import { Settings } from '@dshfiles/dshx/effect/settings'
import { Effect } from 'effect'
import { CodeHighlighter } from './code-highlighter-promise.js'
import type { HtmlPage } from './html-page.js'
import { htmlRenderSettings, type HtmlRenderSettingsValue } from './settings.js'

export const HtmlRenderSettings = Settings.Tag<HtmlRenderSettingsValue>(htmlRenderSettings.namespace)

/** The page a card shows: its code blocks coloured unless the setting is off. Size limits apply to the source, before this. */
export const highlightedPage = Effect.fn('html page highlight')(function* (page: HtmlPage) {
  const settings = yield* HtmlRenderSettings
  if (!(yield* settings.get).highlightCode) return page
  const highlighter = yield* CodeHighlighter
  return { ...page, html: yield* highlighter.highlightPage(page.html) }
})
