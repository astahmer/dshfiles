/**
 * Pure rules of the seasonal theme: when it is active, which `<html>` attributes it writes, and the Christmas countdown.
 * No DOM, no clock of its own: the caller passes `now`.
 */

/** The saved Appearance theme (ui-styles `customTheme`) the decorations follow. */
export const CHRISTMAS_THEME_ID = 'christmas'

/** Root attribute that scopes every rule in `seasonal.css`; absent means no rule applies. */
export const THEME_ATTRIBUTE = 'data-seasonal-theme' as const

export interface SeasonalSettings {
  readonly enabled: boolean
  readonly santaHat: boolean
  readonly composerSnow: boolean
  readonly garland: boolean
  readonly snowflakeSpinner: boolean
  readonly countdown: boolean
  readonly snowfall: boolean
}

/** Schema defaults, also used while the settings mirror has no value yet. Snowfall is off: Snow Pines already snows. */
export const SEASONAL_DEFAULTS: SeasonalSettings = {
  enabled: true,
  santaHat: true,
  composerSnow: true,
  garland: true,
  snowflakeSpinner: true,
  countdown: true,
  snowfall: false,
}

/** The CSS-drawn decorations. The countdown is a status item, not a flag. */
const DECORATIONS = ['santaHat', 'composerSnow', 'garland', 'snowflakeSpinner', 'snowfall'] as const satisfies readonly (keyof SeasonalSettings)[]

/** Every setting, for comparing two values without widening. */
export const SETTING_KEYS = ['enabled', 'countdown', ...DECORATIONS] as const satisfies readonly (keyof SeasonalSettings)[]

/** Each decoration's root flag. */
export const DECORATION_ATTRIBUTES = {
  santaHat: 'data-seasonal-santa-hat',
  composerSnow: 'data-seasonal-composer-snow',
  garland: 'data-seasonal-garland',
  snowflakeSpinner: 'data-seasonal-snowflake-spinner',
  snowfall: 'data-seasonal-snowfall',
} as const satisfies Record<(typeof DECORATIONS)[number], `data-seasonal-${string}`>

/** An attribute this plugin may write on `<html>`. */
export type SeasonalAttribute = typeof THEME_ATTRIBUTE | (typeof DECORATION_ATTRIBUTES)[keyof typeof DECORATION_ATTRIBUTES]

/** Every attribute this plugin may write on `<html>`, so a change can remove what no longer applies. */
export const ALL_ATTRIBUTES: readonly SeasonalAttribute[] = [THEME_ATTRIBUTE, ...Object.values(DECORATION_ATTRIBUTES)]

/** Fill a partial or missing settings value with the schema defaults. */
const withDefaults = (value: Partial<SeasonalSettings> | undefined): SeasonalSettings => ({ ...SEASONAL_DEFAULTS, ...value })

/** Active only while the plugin is on and the Appearance theme in use is the saved theme `christmas`; no date window. */
const isActive = (input: { readonly enabled: boolean; readonly customTheme: string | undefined }): boolean =>
  input.enabled && input.customTheme === CHRISTMAS_THEME_ID

/** The attributes `<html>` should carry: none while inactive, else the theme plus one flag per decoration that is on. */
const seasonalAttributes = (settings: SeasonalSettings, customTheme: string | undefined): ReadonlyMap<SeasonalAttribute, string> => {
  const attributes = new Map<SeasonalAttribute, string>()
  if (!isActive({ enabled: settings.enabled, customTheme })) return attributes
  attributes.set(THEME_ATTRIBUTE, CHRISTMAS_THEME_ID)
  for (const key of DECORATIONS) if (settings[key]) attributes.set(DECORATION_ATTRIBUTES[key], '')
  return attributes
}

const DAY_MS = 86_400_000

/** The countdown shows for the last month before Christmas only, not all year. */
const COUNTDOWN_WINDOW_DAYS = 31

/**
 * Whole local days from `now` to December 25 of the same year, negative once it has passed. Counted on calendar dates in
 * UTC so a daylight-saving change never makes a 23 h day.
 */
const calendarDaysUntilChristmas = (now: Date): number => {
  const year = now.getFullYear()
  return Math.round((Date.UTC(year, 11, 25) - Date.UTC(year, now.getMonth(), now.getDate())) / DAY_MS)
}

/** The countdown's day count: 0 on Christmas Day, null outside the window (more than 31 days before, or after the 25th). */
const daysUntilChristmas = (now: Date): number | null => {
  const days = calendarDaysUntilChristmas(now)
  return days < 0 || days > COUNTDOWN_WINDOW_DAYS ? null : days
}

/** Milliseconds until the next local midnight: the countdown's one timer per day. */
const msUntilNextMidnight = (now: Date): number => {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  return Math.max(1_000, midnight.getTime() - now.getTime())
}

/** The countdown's text, or null when it hides. */
const countdownText = (days: number | null): string | null => {
  if (days === null) return null
  if (days === 0) return 'Merry Christmas'
  return days === 1 ? '1 day to Christmas' : `${String(days)} days to Christmas`
}

/** The seasonal theme's pure rules, grouped for the controller, the countdown and the tests. */
export class SeasonalModel {
  static readonly withDefaults = withDefaults
  static readonly isActive = isActive
  static readonly attributes = seasonalAttributes
  static readonly calendarDaysUntilChristmas = calendarDaysUntilChristmas
  static readonly daysUntilChristmas = daysUntilChristmas
  static readonly msUntilNextMidnight = msUntilNextMidnight
  static readonly countdownText = countdownText
}
