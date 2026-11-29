import { realpath } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { openInIdeApi } from '../../../../../plugins/@dshfiles/open-in-ide/src/api.js'
import { connectDshxApiClient } from '../../../packages/dshx/src/platform/index.js'
import { Then } from '../bdd.js'
import { finishJourneyAssertions, profileFor, recordAssertion } from '../steps.js'

const button = (page: Page) => page.locator('[data-open-in-ide]').first()

Then('the thread header shows an Open in Rider button', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'open-in-ide-header-button', async () => {
    await expect(button(page)).toBeVisible({ timeout: 30_000 })
    await expect(button(page)).toHaveAccessibleName('Open in Rider')
    await expect(button(page)).toBeEnabled()
  })
  await button(page).hover()
  await expect(page.getByRole('tooltip').filter({ hasText: 'Open in Rider' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('open-in-ide-header.png') })
})

Then("the Host aims Open in at the thread's working directory", async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'open-in-ide-target', async () => {
    const folder = await realpath(profileFor(page).homeRoot)
    const client = await connectDshxApiClient(openInIdeApi, { url: profileFor(page).url })
    expect(await client.target({ path: folder })).toEqual({ path: folder, source: 'working-directory', application: 'Rider' })
    expect(await client.settings({})).toEqual({ application: 'Rider', headerButton: true })
  })
})

Then('the Open in button fits a 390 px phone screen', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'open-in-ide-phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('[data-open-in-ide]')).not.toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })
  await finishJourneyAssertions(page)
})
