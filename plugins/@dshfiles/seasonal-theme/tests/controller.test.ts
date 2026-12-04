import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SeasonalSettings } from '../src/activation.js'
import { createSeasonalController, type Source } from '../src/controller.js'

/** A settable source with a subscriber count, standing in for the settings mirror and the Appearance form. */
const source = <T>(initial: T) => {
  let value = initial
  const listeners = new Set<() => void>()
  const face: Source<T> = {
    getSnapshot: () => value,
    subscribe: listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    face,
    set: (next: T) => {
      value = next
      for (const listener of listeners) listener()
    },
    listeners,
  }
}

const seasonalAttributesOf = (root: HTMLElement): Record<string, string> =>
  Object.fromEntries(
    root
      .getAttributeNames()
      .filter(name => name.startsWith('data-seasonal'))
      .map(name => [name, root.getAttribute(name) ?? '']),
  )

const setup = (settings: Partial<SeasonalSettings> | undefined, customTheme: string | undefined) => {
  const root = document.createElement('html')
  const settingsSource = source<Partial<SeasonalSettings> | undefined>(settings)
  const themeSource = source<string | undefined>(customTheme)
  const controller = createSeasonalController({ root, settings: settingsSource.face, customTheme: themeSource.face })
  return { root, settingsSource, themeSource, controller }
}

afterEach(() => vi.restoreAllMocks())

describe('createSeasonalController', () => {
  it('marks <html> with the theme and the enabled decorations while christmas is in use', () => {
    const { root, controller } = setup(undefined, 'christmas')
    controller.start()
    expect(seasonalAttributesOf(root)).toEqual({
      'data-seasonal-theme': 'christmas',
      'data-seasonal-santa-hat': '',
      'data-seasonal-composer-snow': '',
      'data-seasonal-garland': '',
      'data-seasonal-snowflake-spinner': '',
    })
    expect(controller.getSnapshot().active).toBe(true)
  })

  it('writes nothing for another theme, and removes everything when the theme changes away', () => {
    const { root, themeSource, controller } = setup(undefined, 'snow-pines')
    controller.start()
    expect(seasonalAttributesOf(root)).toEqual({})
    themeSource.set('christmas')
    expect(root.hasAttribute('data-seasonal-theme')).toBe(true)
    themeSource.set('')
    expect(seasonalAttributesOf(root)).toEqual({})
    expect(controller.getSnapshot().active).toBe(false)
  })

  it('turns one decoration off without touching the others, live', () => {
    const { root, settingsSource, controller } = setup({ garland: true }, 'christmas')
    controller.start()
    const setAttribute = vi.spyOn(root, 'setAttribute')
    settingsSource.set({ garland: false })
    expect(root.hasAttribute('data-seasonal-garland')).toBe(false)
    expect(root.hasAttribute('data-seasonal-santa-hat')).toBe(true)
    expect(root.hasAttribute('data-seasonal-theme')).toBe(true)
    // Attributes that keep their value are not rewritten, so the change costs one style recalculation.
    expect(setAttribute).not.toHaveBeenCalled()
  })

  it('removes every decoration when the plugin is switched off', () => {
    const { root, settingsSource, controller } = setup(undefined, 'christmas')
    controller.start()
    settingsSource.set({ enabled: false })
    expect(seasonalAttributesOf(root)).toEqual({})
  })

  it('notifies subscribers only when the state changes', () => {
    const { settingsSource, themeSource, controller } = setup(undefined, 'christmas')
    controller.start()
    const listener = vi.fn()
    controller.subscribe(listener)
    themeSource.set('christmas')
    expect(listener).not.toHaveBeenCalled()
    settingsSource.set({ countdown: false })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().settings.countdown).toBe(false)
  })

  it('tells subscribers it went inactive when stopped', () => {
    const { controller } = setup(undefined, 'christmas')
    const stop = controller.start()
    const listener = vi.fn()
    controller.subscribe(listener)
    stop()
    expect(controller.getSnapshot().active).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('unsubscribes and clears its attributes when stopped', () => {
    const { root, settingsSource, themeSource, controller } = setup(undefined, 'christmas')
    const stop = controller.start()
    stop()
    expect(seasonalAttributesOf(root)).toEqual({})
    expect(settingsSource.listeners.size).toBe(0)
    expect(themeSource.listeners.size).toBe(0)
  })
})
