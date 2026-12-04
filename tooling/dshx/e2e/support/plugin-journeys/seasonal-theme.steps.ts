import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import type * as Schema from 'effect/Schema'
import { GALLERY_THEMES } from '../../../../../plugins/@dshfiles/plugin-ui/src/theme/gallery.ts'
import type { ThemeDefinition } from '../../../../../plugins/@dshfiles/plugin-ui/src/theme/theme-definition.ts'
import { SeasonalModel } from '../../../../../plugins/@dshfiles/seasonal-theme/src/activation.js'
import { DSHFILES_ROOT } from '../../../packages/dshx/src/project/local-bundles.js'
import { Then, When } from '../bdd.js'
import { finishJourneyAssertions, profileFor, recordAssertion } from '../steps.js'

/** Write one setting through `dshx config set`, as a user script would (the Appearance form has no field for a saved theme id). */
const configSet = (page: Page, namespace: string, path: string, value: Schema.Json | readonly ThemeDefinition[]): void => {
  execFileSync(
    process.execPath,
    [join(DSHFILES_ROOT, 'tooling/dshx/packages/dshx/dist/cli/bin.js'), 'config', 'set', namespace, path, JSON.stringify(value), '--url', profileFor(page).url],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
}

/** Whether a pseudo-element of the first element matching `selector` draws a seasonal SVG. */
const drawsSvg = (page: Page, selector: string, pseudo: '::before' | '::after') =>
  page.evaluate(
    ({ selector, pseudo }) => {
      const element = document.querySelector(selector)
      if (element === null) return false
      const style = getComputedStyle(element, pseudo)
      return style.content !== 'none' && style.backgroundImage.includes('data:image/svg+xml') && style.pointerEvents === 'none'
    },
    { selector, pseudo },
  )

const seasonalAttributes = (page: Page) =>
  page.evaluate(() =>
    document.documentElement
      .getAttributeNames()
      .filter(name => name.startsWith('data-seasonal'))
      .sort(),
  )

Then('no seasonal decoration shows while another theme is in use', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'seasonal-theme-inert', async () => {
    await expect(page.locator('[data-sidebar-brand-mark]').first()).toBeVisible()
    expect(await seasonalAttributes(page)).toEqual([])
    expect(await drawsSvg(page, '[data-sidebar-brand-mark]', '::after')).toBe(false)
  })
})

When('the Appearance theme {string} is chosen', async ({ page }: { page: Page }, theme: string) => {
  // A saved theme of that id must exist, as the user's does (Snow Pines renamed): an id alone falls back to the preset.
  const pines = GALLERY_THEMES.find(candidate => candidate.id === 'snow-pines')
  if (pines === undefined) throw new Error('The Snow Pines gallery theme is missing.')
  configSet(page, 'dshfiles-ui-styles', 'customThemes', [{ ...pines, id: theme, label: 'Christmas' }])
  configSet(page, 'dshfiles-ui-styles', 'customTheme', theme)
  await expect(page.locator('html')).toHaveAttribute('data-seasonal-theme', theme, { timeout: 20_000 })
})

Then('the sidebar logo wears a Santa hat, a garland hangs under the header and snow rests on the composer', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'seasonal-theme-decorations', async () => {
    expect(await seasonalAttributes(page)).toEqual([
      'data-seasonal-composer-snow',
      'data-seasonal-garland',
      'data-seasonal-santa-hat',
      'data-seasonal-snowflake-spinner',
      'data-seasonal-theme',
    ])
    await expect.poll(() => drawsSvg(page, '[data-sidebar-brand-mark]', '::after')).toBe(true)
    await expect.poll(() => drawsSvg(page, '[data-sidebar-brand-row]', '::before')).toBe(true)
    await expect(page.locator('[data-composer-card]').first()).toBeVisible()
    await expect.poll(() => drawsSvg(page, '[data-composer-card]', '::before')).toBe(true)
    // The garland's glow is the only animation, and it animates opacity alone.
    const glow = await page.evaluate(() => {
      const row = document.querySelector('[data-sidebar-brand-row]')
      return row === null ? undefined : getComputedStyle(row, '::after').animationName
    })
    expect(glow).toBe('dshfiles-seasonal-twinkle')
  })
})

Then('the garland holds still when the system asks for less motion', async ({ page }: { page: Page }) => {
  const garlandAnimation = () =>
    page.evaluate(() => {
      const row = document.querySelector('[data-sidebar-brand-row]')
      return row === null ? undefined : getComputedStyle(row, '::after').animationName
    })
  await recordAssertion(page, 'seasonal-theme-reduced-motion', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    try {
      await expect.poll(garlandAnimation).toBe('none')
    } finally {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }
    await expect.poll(garlandAnimation).toBe('dshfiles-seasonal-twinkle')
  })
})

Then('the status strip counts the days to Christmas in the month before it', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'seasonal-theme-countdown', async () => {
    // The browser's clock decides the text; outside November 24 – December 25 the item hides instead.
    const today = await page.evaluate(() => {
      const now = new Date()
      return [now.getFullYear(), now.getMonth(), now.getDate()] as const
    })
    const expected = SeasonalModel.countdownText(SeasonalModel.daysUntilChristmas(new Date(today[0], today[1], today[2], 12)))
    const item = page.getByTestId('status-item-seasonal-countdown')
    if (expected === null) await expect(item).toHaveCount(0)
    else await expect(item.first()).toContainText(expected)
  })
})

/** The document's start time per page: a reload would start a new document with a later origin. */
const documentOrigins = new WeakMap<Page, number>()
const documentOrigin = (page: Page) => page.evaluate(() => performance.timeOrigin)

When('the seasonal garland is turned off in its settings', async ({ page }: { page: Page }) => {
  documentOrigins.set(page, await documentOrigin(page))
  configSet(page, 'dshfiles-seasonal-theme', 'garland', false)
  await expect(page.locator('html')).not.toHaveAttribute('data-seasonal-garland', /.*/, { timeout: 20_000 })
})

Then('the garland is gone while the hat and the snow stay, without a reload', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'seasonal-theme-one-off-live', async () => {
    expect(await drawsSvg(page, '[data-sidebar-brand-row]', '::before')).toBe(false)
    expect(await drawsSvg(page, '[data-sidebar-brand-mark]', '::after')).toBe(true)
    expect(await drawsSvg(page, '[data-composer-card]', '::before')).toBe(true)
    expect(await documentOrigin(page)).toBe(documentOrigins.get(page))
  })
})

When('the seasonal garland is turned back on', async ({ page }: { page: Page }) => {
  configSet(page, 'dshfiles-seasonal-theme', 'garland', true)
  await expect(page.locator('html')).toHaveAttribute('data-seasonal-garland', /.*/, { timeout: 20_000 })
})

When('the window is phone width', async ({ page }: { page: Page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
})

Then('the decorated page fits the phone width', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'seasonal-theme-phone-width', async () => {
    await expect(page.locator('html')).toHaveAttribute('data-seasonal-theme', 'christmas')
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    const composer = page.locator('[data-composer-card]').first()
    await expect(composer).toBeVisible()
    // The snow cap stays inside the card's width, inset past its rounded corners.
    const cap = await composer.evaluate(card => {
      const style = getComputedStyle(card, '::before')
      return { left: parseFloat(style.left), right: parseFloat(style.right), width: card.getBoundingClientRect().width }
    })
    expect(cap.left).toBeGreaterThanOrEqual(0)
    expect(cap.right).toBeGreaterThanOrEqual(0)
    expect(cap.width).toBeLessThanOrEqual(390)
  })
  await page.screenshot({ path: test.info().outputPath('christmas-decorations-phone.png') })
  await finishJourneyAssertions(page)
})
