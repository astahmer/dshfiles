import { mkdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { expect, test, type CDPSession, type Page, type Route } from '@playwright/test'
import { Schema } from 'effect'
import { openInIdeApi } from '../../../../../plugins/@dshfiles/open-in-ide/src/api.js'
import { ApiChannelModel } from '../../../packages/dshx/src/api/channel.js'
import { withUnknownProperties } from '../../../packages/dshx/src/schema.js'
import { connectDshxApiClient } from '../../../packages/dshx/src/platform/index.js'
import { Then, When } from '../bdd.js'
import { finishJourneyAssertions, profileFor, recordAssertion } from '../steps.js'
import { createScratchDirectory, registerWorkspaceFolder, sendMessage } from '../threads.js'

const button = (page: Page) => page.locator('[data-open-in-ide]').first()
const projects = new WeakMap<Page, string>()
const openRequests = new WeakMap<Page, { readonly sessionId: string | undefined; readonly path: string | undefined }[]>()

/** The browser's Connection route for one method of the open-in-ide API. */
const endpoint = (method: 'open' | 'target') =>
  `${ApiChannelModel.apiChannel(openInIdeApi.owner ?? '@dshfiles/open-in-ide', openInIdeApi.id).slice(1)}/${method}`

/** The Connection RPC envelope the browser posts; only the fields this journey reads are checked. */
const connectionRequestSchema = withUnknownProperties({
  method: Schema.String,
  payload: withUnknownProperties({
    input: Schema.optional(withUnknownProperties({ sessionId: Schema.optional(Schema.String), path: Schema.optional(Schema.String) })),
  }),
})

/**
 * Every open request the page sends is recorded, then answered by the read-only `target` method: the Host resolves the
 * very request the button built, and the scratch Host never runs /usr/bin/open.
 */
const redirectOpenToTarget = async (page: Page): Promise<void> => {
  const requests: { sessionId: string | undefined; path: string | undefined }[] = []
  openRequests.set(page, requests)
  await page.route(
    url => url.pathname === `/api/${endpoint('open')}`,
    async (route: Route) => {
      const raw: unknown = route.request().postDataJSON()
      const body = Schema.decodeUnknownSync(connectionRequestSchema)(raw)
      requests.push({ sessionId: body.payload.input?.sessionId, path: body.payload.input?.path })
      await route.continue({
        url: route
          .request()
          .url()
          .replace(/\/open$/u, '/target'),
        postData: JSON.stringify({ ...body, method: endpoint('target') }),
      })
    },
  )
}

When('a thread runs a turn in a fresh project folder', async ({ page }: { page: Page }) => {
  const root = await createScratchDirectory('dshx-open-in-ide-e2e-')
  const project = join(root, 'ide-project')
  await mkdir(project)
  projects.set(page, project)
  await registerWorkspaceFolder(page, project)
  await sendMessage(page, 'open in ide journey turn')
})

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

Then("pressing it asks the Host to open that thread, which aims at the thread's project folder", async ({ page }: { page: Page }) => {
  const project = projects.get(page)
  if (project === undefined) throw new Error('No project folder: run "a thread runs a turn in a fresh project folder" first.')
  await redirectOpenToTarget(page)
  await button(page).click()
  let sessionId = ''
  await recordAssertion(page, 'open-in-ide-header-binding', async () => {
    await expect.poll(() => openRequests.get(page)?.length, { timeout: 15_000 }).toBe(1)
    await expect(page.getByText(`Opened ${basename(project)} in Rider`, { exact: true })).toBeVisible({ timeout: 15_000 })
    // The button names its own thread and nothing else: the folder is the Host's to resolve.
    const [request, ...more] = openRequests.get(page) ?? []
    expect(more).toEqual([])
    expect(request?.path).toBeUndefined()
    expect(request?.sessionId).toMatch(/\S/u)
    sessionId = request?.sessionId ?? ''
  })
  // Only this thread works in the fresh project folder, so resolving to it proves the button sent this thread.
  await recordAssertion(page, 'open-in-ide-target', async () => {
    const client = await connectDshxApiClient(openInIdeApi, { url: profileFor(page).url })
    const target = await client.target({ sessionId })
    expect(await realpath(target.path)).toBe(await realpath(project))
    expect(await realpath(target.path)).not.toBe(await realpath(profileFor(page).homeRoot))
    expect(target).toMatchObject({ source: 'working-directory', application: 'Rider' })
    expect(await client.settings({})).toEqual({ application: 'Rider', headerButton: true })
  })
})

Then('the Open in button is a touch target that works from the keyboard on a 390 px phone screen', async ({ page }: { page: Page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  // A touch screen, so `pointer: coarse` matches and the button takes its 44 px touch size.
  const cdp: CDPSession = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  try {
    await recordAssertion(page, 'open-in-ide-phone', async () => {
      expect(await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true)
      await expect(button(page)).toBeVisible()
      await expect(button(page)).toBeInViewport()
      await expect
        .poll(async () => {
          const box = await button(page).boundingBox()
          return box === null ? 0 : Math.min(box.width, box.height)
        })
        .toBeGreaterThanOrEqual(44)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    })
    await recordAssertion(page, 'open-in-ide-keyboard', async () => {
      await button(page).focus()
      await expect(button(page)).toBeFocused()
      await page.keyboard.press('Enter')
      await expect.poll(() => openRequests.get(page)?.length).toBe(2)
    })
  } finally {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await cdp.detach()
  }
  await finishJourneyAssertions(page)
})
