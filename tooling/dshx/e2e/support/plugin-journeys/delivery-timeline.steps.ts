import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { Given, Then, When } from '../bdd.js'
import { bootComposedPluginProfile } from '../boot.js'
import { openGlobalPanel } from '../plugin-view-names.js'
import { registerScratchWorkspace } from '../../../packages/dshx/src/project/scratch-workspace.js'
import { browserDiagnosticsFor, finishJourneyAssertions, recordAssertion, visitIsolatedPluginProfile } from '../steps.js'

Given('the isolated delivery timeline profile has fixture GitHub data', async ({ page }: { page: Page }) => {
  const profile = await bootComposedPluginProfile({
    packageIds: ['@dshfiles/delivery-timeline'],
    profileLabel: '@dshfiles/delivery-timeline',
    seedKey: 'delivery-timeline-v1',
    seedHome: async home => {
      const bin = join(home, 'fixture-bin')
      await mkdir(bin)
      const project = join(home, 'fixture-project')
      await mkdir(project)
      await registerScratchWorkspace(home, project)
      const pr = {
        number: 7,
        title: 'Fixture delivery PR',
        html_url: 'https://github.com/acme/app/pull/7',
        created_at: '2026-11-01T10:00:00Z',
        updated_at: '2026-11-01T11:00:00Z',
        draft: false,
        head: { sha: '1234567890abcdef' },
      }
      const run = {
        id: 8,
        workflow_id: 9,
        run_attempt: 1,
        name: 'Fixture CI',
        html_url: 'https://github.com/acme/app/actions/runs/8',
        head_sha: pr.head.sha,
        status: 'completed',
        conclusion: 'failure',
        created_at: pr.created_at,
        updated_at: pr.updated_at,
        run_started_at: pr.created_at,
        pull_requests: [{ number: 7 }],
      }
      await writeFile(
        join(bin, 'gh'),
        `#!${process.execPath}\nprocess.stdout.write(JSON.stringify(process.argv.join(' ').includes('/pulls?') ? ${JSON.stringify([pr])} : ${JSON.stringify({ total_count: 1, workflow_runs: [run] })}))\n`,
        { mode: 0o755 },
      )
      return { hostPathPrefix: bin }
    },
  })
  await visitIsolatedPluginProfile(page, profile)
})
When('the Delivery timeline page is opened', async ({ page }: { page: Page }) => {
  await openGlobalPanel(page, 'Delivery timeline')
  await expect(page.getByRole('heading', { name: 'Delivery timeline', exact: true })).toBeVisible()
})
When('repository {string} is read in Delivery timeline', async ({ page }: { page: Page }, repository: string) => {
  await page.getByRole('textbox', { name: 'GitHub owner/repository' }).fill(repository)
  await page.getByRole('button', { name: 'Read repository', exact: true }).click()
})
Then('Delivery timeline shows the fixture PR and failed Actions run', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'fixture-history', async () => {
    await expect(page.getByRole('link', { name: '#7 Fixture delivery PR' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Fixture CI · failure' })).toBeVisible()
    await expect(page.getByText('No explicit DSH links', { exact: true })).toBeVisible()
    await expect(page.getByRole('status')).toContainText('Last GitHub read')
  })
  await page.screenshot({ path: test.info().outputPath('delivery-timeline-desktop.png') })
})
Then('Delivery timeline fits a 390 px phone screen', async ({ page }: { page: Page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('heading', { name: 'Delivery timeline', exact: true }).scrollIntoViewIfNeeded()
  await expect(page.getByRole('dialog', { name: 'Navigation', exact: true })).toBeHidden()
  await recordAssertion(page, 'phone-layout', async () => {
    await expect(page.getByRole('heading', { name: 'Delivery timeline', exact: true })).toBeVisible()
    const overflow = await page
      .locator('section.dshx-root')
      .last()
      .evaluate(node => node.scrollWidth > node.clientWidth + 1)
    expect(overflow).toBe(false)
  })
  await page.screenshot({ path: test.info().outputPath('delivery-timeline-mobile.png') })
})
Then('the Delivery timeline journey has no browser errors', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'clean-browser', () => expect(browserDiagnosticsFor(page)).toEqual([]))
  await finishJourneyAssertions(page)
})
