import type { Source } from './controller.js'

/** The part of a ConfigForms snapshot of the Appearance namespace (`dshfiles-ui-styles`) this plugin reads. */
export interface AppearanceSnapshot {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly value?: { readonly customTheme?: unknown; readonly customThemes?: unknown } | undefined
}

/**
 * The saved theme in use: `customTheme` only when `customThemes` holds an entry with that id. Appearance falls back to
 * the preset when the id names no saved theme, so the decorations must not show then either.
 */
const savedThemeInUse = (value: AppearanceSnapshot['value']): string | undefined => {
  const wanted = value?.customTheme
  if (typeof wanted !== 'string' || wanted === '') return undefined
  const saved = value?.customThemes
  if (!Array.isArray(saved)) return undefined
  return saved.some(entry => typeof entry === 'object' && entry !== null && 'id' in entry && entry.id === wanted) ? wanted : undefined
}

/**
 * The saved theme in use as a controller source. While the form reloads (`loading`) it keeps the last ready answer, as
 * ui-styles keeps its applied theme, so a reload of the mirror never flickers the decorations off and on.
 */
const customThemeSource = (form: Source<AppearanceSnapshot>): Source<string | undefined> => {
  let lastReady: string | undefined
  return {
    getSnapshot: () => {
      const snapshot = form.getSnapshot()
      if (snapshot.status === 'loading') return lastReady
      lastReady = snapshot.status === 'ready' ? savedThemeInUse(snapshot.value) : undefined
      return lastReady
    },
    subscribe: listener => form.subscribe(listener),
  }
}

/** Reading the Appearance settings at the boundary. */
export class AppearanceRead {
  static readonly savedThemeInUse = savedThemeInUse
  static readonly customThemeSource = customThemeSource
}
