import { ALL_ATTRIBUTES, SETTING_KEYS, SeasonalModel, THEME_ATTRIBUTE, type SeasonalSettings } from './activation.js'

/** A value the controller reads and is told about when it changes: a settings mirror, the Appearance form. */
export interface Source<T> {
  readonly getSnapshot: () => T
  readonly subscribe: (listener: () => void) => () => void
}

export interface SeasonalState {
  readonly active: boolean
  readonly settings: SeasonalSettings
}

export interface SeasonalController extends Source<SeasonalState> {
  /** Subscribe to both sources and write the attributes; the returned function removes them all. */
  readonly start: () => () => void
}

const sameSettings = (left: SeasonalSettings, right: SeasonalSettings): boolean => SETTING_KEYS.every(key => left[key] === right[key])

/**
 * The plugin's only moving part. It runs on a settings or theme change, never on a timer or a session event, and writes
 * an `<html>` attribute only when its value changes, so an unrelated mirror update costs no style recalculation.
 */
export const createSeasonalController = (input: {
  readonly root: HTMLElement
  readonly settings: Source<Partial<SeasonalSettings> | undefined>
  readonly customTheme: Source<string | undefined>
}): SeasonalController => {
  const { root } = input
  const listeners = new Set<() => void>()
  let state: SeasonalState = { active: false, settings: SeasonalModel.withDefaults(undefined) }

  const sync = (): void => {
    const settings = SeasonalModel.withDefaults(input.settings.getSnapshot())
    const wanted = SeasonalModel.attributes(settings, input.customTheme.getSnapshot())
    for (const name of ALL_ATTRIBUTES) {
      const value = wanted.get(name)
      if (value === undefined) {
        if (root.hasAttribute(name)) root.removeAttribute(name)
      } else if (root.getAttribute(name) !== value) root.setAttribute(name, value)
    }
    const active = wanted.has(THEME_ATTRIBUTE)
    if (active === state.active && sameSettings(settings, state.settings)) return
    state = { active, settings }
    for (const listener of listeners) listener()
  }

  return {
    getSnapshot: () => state,
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start: () => {
      const unsubscribeSettings = input.settings.subscribe(sync)
      const unsubscribeTheme = input.customTheme.subscribe(sync)
      sync()
      return () => {
        unsubscribeSettings()
        unsubscribeTheme()
        for (const name of ALL_ATTRIBUTES) root.removeAttribute(name)
        if (!state.active) return
        state = { active: false, settings: state.settings }
        for (const listener of listeners) listener()
      }
    },
  }
}
