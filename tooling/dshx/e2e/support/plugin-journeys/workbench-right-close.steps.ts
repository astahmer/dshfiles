import { expect, test, type Locator, type Page } from '@playwright/test'
import { StartupDialogs } from '../../../packages/dshx/src/project/startup-dialogs.js'
import { Then } from '../bdd.js'
import { recordAssertion, finishJourneyAssertions } from '../steps.js'

const right = (page: Page): Locator => page.locator('[data-workbench-region="right"]').first()
const openRight = async (page: Page): Promise<void> => {
  await page.locator('[data-workbench-region="main"]').getByRole('button', { name: 'Pane options', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Open thread panel', exact: true }).click()
  await expect(right(page)).toBeVisible()
}
const choose = async (page: Page, name: string): Promise<void> => {
  const picker = right(page).getByRole('region', { name: 'Choose a view', exact: true }).filter({ visible: true })
  await expect(picker).toHaveCount(1)
  await picker.getByRole('textbox', { name: 'Search views', exact: true }).fill(name)
  await picker.getByRole('button', { name, exact: true }).click()
  await expect(picker).toBeHidden()
}
const toggleRight = async (page: Page): Promise<void> => {
  await page.locator('[data-workbench-region="main"]').getByRole('button', { name: 'Pane options', exact: true }).first().focus()
  const mac = await page.evaluate(() => (document.documentElement.dataset.platform ?? navigator.platform).toLowerCase().includes('mac'))
  await page.keyboard.press(mac ? 'Meta+Shift+B' : 'Control+Shift+B')
}

const closeTab = async (page: Page, name: string): Promise<void> => {
  await right(page)
    .getByRole('tab', { name, exact: true })
    .getByRole('button', { name: `Close ${name}`, exact: true })
    .click()
}

Then('right-pane controls preserve the lone draft and discard only the empty chooser', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'workbench-right-toggle-preserves-live-draft', async () => {
    await closeTab(page, 'New tab')
    await expect(right(page).getByRole('tab')).toHaveCount(1)
    const draft = right(page).getByRole('textbox', { name: 'Scratchpad', exact: true })
    const original = await draft.elementHandle()
    if (original === null) throw new Error('The Scratchpad draft did not mount.')
    const text = await draft.inputValue()
    for (const control of ['shortcut', 'icon']) {
      if (control === 'shortcut') await toggleRight(page)
      if (control === 'icon') await right(page).getByRole('button', { name: 'Close pane', exact: true }).click()
      await expect(right(page)).toBeHidden()
      expect(await original.evaluate(element => element.isConnected)).toBe(true)
      await toggleRight(page)
      await expect(draft).toHaveValue(text)
      expect(await draft.evaluate((element, retained) => element === retained, original)).toBe(true)
      await expect(right(page).getByTestId('mounts')).toHaveText('1')
    }
  })
  await recordAssertion(page, 'workbench-right-toggle-retires-chooser', async () => {
    // A chooser the pane holds alone is retired by the toggle; the reopen then restores the pane's last view (F20).
    await right(page).getByRole('button', { name: 'New tab', exact: true }).first().click()
    await closeTab(page, 'Workbench: Scratchpad')
    const chooser = right(page).getByRole('tab', { name: 'New tab', exact: true })
    await expect(chooser).toBeVisible()
    await toggleRight(page)
    await expect(right(page)).toBeHidden()
    await expect(right(page).getByRole('tab', { includeHidden: true })).toHaveCount(0)
    await toggleRight(page)
    await expect(right(page).getByRole('tab', { name: 'Workbench: Scratchpad', exact: true })).toBeVisible()
    await expect(chooser).toHaveCount(0)
    await right(page).getByRole('button', { name: 'Close pane', exact: true }).click()
    await expect(right(page)).toBeHidden()
  })
  await finishJourneyAssertions(page)
})

Then('closing one of two right tabs keeps the other view and closing the last hides the pane', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'workbench-right-last-close-not-chooser-repair', async () => {
    // The shared add-view path creates its own chooser. Retire the original
    // empty-pane chooser while Scratchpad still keeps this pane populated.
    await closeTab(page, 'New tab')
    await expect(right(page).getByRole('tab')).toHaveCount(1)
    await right(page).getByRole('button', { name: 'New tab', exact: true }).first().click()
    await choose(page, 'Workbench: Ticker')
    await expect(right(page).getByRole('tab')).toHaveCount(2)
    await closeTab(page, 'Workbench: Scratchpad')
    await expect(right(page)).toBeVisible()
    await expect(right(page).getByRole('tab', { name: 'Workbench: Ticker', exact: true })).toBeVisible()
    await expect(right(page).getByTestId('mounts')).toHaveText('1')
    await closeTab(page, 'Workbench: Ticker')
    await expect(right(page)).toBeHidden()
    await expect(right(page).getByRole('tab', { includeHidden: true })).toHaveCount(0)
    await expect(page.locator('[data-workbench-region="main"]')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('right-last-tab-auto-closed.png'), animations: 'disabled' })
  })
})
Then('manual right-pane reopen restores the last view in one click and can close the pane again', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'workbench-right-empty-manual-reopen', async () => {
    // Reopening an emptied pane brings back the view it last showed, not the chooser (F20).
    await openRight(page)
    await expect(right(page).getByRole('tab')).toHaveCount(1)
    await expect(right(page).getByRole('tab', { name: 'Workbench: Ticker', exact: true })).toBeVisible()
    await expect(right(page).getByRole('region', { name: 'Choose a view', exact: true })).toHaveCount(0)
    await closeTab(page, 'Workbench: Ticker')
    await expect(right(page)).toBeHidden()
  })
})
Then('a reload keeps the empty right pane closed and a real view can reopen it', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'workbench-right-empty-close-persists-and-accepts-view', async () => {
    await StartupDialogs.reloadPastProviderSetup(page)
    await expect(right(page)).toBeHidden()
    await openRight(page)
    await choose(page, 'Quota')
    await expect(right(page).getByRole('tab')).toHaveCount(1)
    await expect(right(page).getByRole('tab', { name: 'Quota', exact: true })).toBeVisible()
    await expect(right(page).getByRole('button', { name: 'Add AI account', exact: true })).toBeVisible()
    await closeTab(page, 'Quota')
    await expect(right(page)).toBeHidden()
  })
  await finishJourneyAssertions(page)
})
