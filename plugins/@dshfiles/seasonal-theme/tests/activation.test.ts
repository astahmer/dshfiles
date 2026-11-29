import { describe, expect, it } from 'vitest'
import { SEASONAL_DEFAULTS, SeasonalModel } from '../src/activation.js'

const { countdownText, daysUntilChristmas, isActive, msUntilNextMidnight, withDefaults } = SeasonalModel
const seasonalAttributes = SeasonalModel.attributes

describe('isActive', () => {
  it('is active only for the saved theme christmas with the plugin on', () => {
    expect(isActive({ enabled: true, customTheme: 'christmas' })).toBe(true)
    expect(isActive({ enabled: false, customTheme: 'christmas' })).toBe(false)
    expect(isActive({ enabled: true, customTheme: 'snow-pines' })).toBe(false)
    expect(isActive({ enabled: true, customTheme: '' })).toBe(false)
    expect(isActive({ enabled: true, customTheme: undefined })).toBe(false)
    expect(isActive({ enabled: true, customTheme: 'Christmas' })).toBe(false)
  })
})

describe('seasonalAttributes', () => {
  it('writes the theme and one flag per decoration that is on', () => {
    expect(Object.fromEntries(seasonalAttributes(SEASONAL_DEFAULTS, 'christmas'))).toEqual({
      'data-seasonal-theme': 'christmas',
      'data-seasonal-santa-hat': '',
      'data-seasonal-composer-snow': '',
      'data-seasonal-garland': '',
      'data-seasonal-snowflake-spinner': '',
    })
  })

  it('drops only the flag of a decoration turned off', () => {
    const attributes = seasonalAttributes({ ...SEASONAL_DEFAULTS, garland: false, snowfall: true }, 'christmas')
    expect(attributes.get('data-seasonal-garland')).toBeUndefined()
    expect(attributes.get('data-seasonal-snowfall')).toBe('')
    expect(attributes.get('data-seasonal-santa-hat')).toBe('')
  })

  it('writes nothing while inactive', () => {
    expect(seasonalAttributes(SEASONAL_DEFAULTS, 'snow-pines').size).toBe(0)
    expect(seasonalAttributes({ ...SEASONAL_DEFAULTS, enabled: false }, 'christmas').size).toBe(0)
  })

  it('falls back to the schema defaults before the settings load', () => {
    expect(withDefaults(undefined)).toEqual(SEASONAL_DEFAULTS)
    expect(withDefaults({ garland: false }).santaHat).toBe(true)
    expect(SEASONAL_DEFAULTS.snowfall).toBe(false)
  })
})

describe('daysUntilChristmas', () => {
  it('counts whole local days to December 25', () => {
    expect(daysUntilChristmas(new Date(2026, 10, 29, 18, 0))).toBe(26)
    expect(daysUntilChristmas(new Date(2026, 11, 24, 23, 59))).toBe(1)
    expect(daysUntilChristmas(new Date(2026, 11, 25, 0, 0))).toBe(0)
    expect(daysUntilChristmas(new Date(2026, 11, 25, 23, 59))).toBe(0)
  })

  it('hides after Christmas', () => {
    expect(daysUntilChristmas(new Date(2026, 11, 26, 0, 0))).toBeNull()
    expect(daysUntilChristmas(new Date(2026, 11, 31, 23, 59))).toBeNull()
  })

  it('shows only in the month before Christmas', () => {
    expect(daysUntilChristmas(new Date(2026, 10, 24, 0, 0))).toBe(31)
    expect(daysUntilChristmas(new Date(2026, 10, 23, 23, 59))).toBeNull()
    expect(daysUntilChristmas(new Date(2026, 0, 1, 12, 0))).toBeNull()
    expect(daysUntilChristmas(new Date(2026, 6, 14, 12, 0))).toBeNull()
  })

  it('counts across a daylight-saving change without an off-by-one', () => {
    // March 29 2026 is a 23-hour day in Europe; the count stays on calendar dates.
    // vitest.config.ts runs in Europe/Paris, where March 29 2026 lasts 23 hours.
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('Europe/Paris')
    expect(SeasonalModel.calendarDaysUntilChristmas(new Date(2026, 2, 28, 12, 0))).toBe(272)
    expect(SeasonalModel.calendarDaysUntilChristmas(new Date(2026, 2, 30, 12, 0))).toBe(270)
  })

  it('reads as a sentence, or nothing when hidden', () => {
    expect(countdownText(26)).toBe('26 days to Christmas')
    expect(countdownText(1)).toBe('1 day to Christmas')
    expect(countdownText(0)).toBe('Merry Christmas')
    expect(countdownText(null)).toBeNull()
  })
})

describe('msUntilNextMidnight', () => {
  it('waits until the next local midnight', () => {
    expect(msUntilNextMidnight(new Date(2026, 11, 24, 23, 0, 0))).toBe(3_600_000)
    expect(msUntilNextMidnight(new Date(2026, 11, 24, 0, 0, 0))).toBe(86_400_000)
  })
})
