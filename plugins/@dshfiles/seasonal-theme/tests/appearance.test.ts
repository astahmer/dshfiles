import { describe, expect, it } from 'vitest'
import { AppearanceRead, type AppearanceSnapshot } from '../src/appearance.js'

const christmas = { id: 'christmas', label: 'Christmas' }

describe('AppearanceRead.savedThemeInUse', () => {
  it('names the saved theme in use when its definition exists', () => {
    expect(AppearanceRead.savedThemeInUse({ customTheme: 'christmas', customThemes: [christmas] })).toBe('christmas')
  })

  it('names nothing when no saved theme has that id, since Appearance then falls back to the preset', () => {
    expect(AppearanceRead.savedThemeInUse({ customTheme: 'christmas' })).toBeUndefined()
    expect(AppearanceRead.savedThemeInUse({ customTheme: 'christmas', customThemes: [] })).toBeUndefined()
    expect(AppearanceRead.savedThemeInUse({ customTheme: 'christmas', customThemes: [{ id: 'nord' }, 'christmas', null] })).toBeUndefined()
    expect(AppearanceRead.savedThemeInUse({ customTheme: '', customThemes: [christmas] })).toBeUndefined()
    expect(AppearanceRead.savedThemeInUse(undefined)).toBeUndefined()
  })
})

describe('AppearanceRead.customThemeSource', () => {
  it('keeps the last ready answer while the form reloads, and drops it when the form is unavailable', () => {
    let snapshot: AppearanceSnapshot = { status: 'loading' }
    const source = AppearanceRead.customThemeSource({ getSnapshot: () => snapshot, subscribe: () => () => undefined })
    expect(source.getSnapshot()).toBeUndefined()
    snapshot = { status: 'ready', value: { customTheme: 'christmas', customThemes: [christmas] } }
    expect(source.getSnapshot()).toBe('christmas')
    snapshot = { status: 'loading' }
    expect(source.getSnapshot()).toBe('christmas')
    snapshot = { status: 'unavailable' }
    expect(source.getSnapshot()).toBeUndefined()
  })
})
