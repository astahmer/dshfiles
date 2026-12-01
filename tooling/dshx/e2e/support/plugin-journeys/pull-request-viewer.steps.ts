import { execFileSync } from 'node:child_process'
import { chmod, copyFile, mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { registerScratchWorkspace } from '../../../packages/dshx/src/project/scratch-workspace.js'
import { Given, Then, When } from '../bdd.js'
import { bootComposedPluginProfile } from '../boot.js'
import { finishJourneyAssertions, recordAssertion, visitIsolatedPluginProfile } from '../steps.js'
import { sendMessage } from '../threads.js'

const FIXTURES = new URL('../../../../../plugins/@dshfiles/pull-request-viewer/tests/fixtures/', import.meta.url)
const OPEN_TITLE = 'Default to expiring login tokens'
const OPEN_URL = 'https://github.com/cli/cli/pull/15108'

/**
 * A stand-in for the GitHub CLI: the viewer's searches, sizes, detail and files come from the captured cli/cli
 * fixtures, the branch lookup finds the open pull request for `feature-login`, and the pull-requests watcher's batched
 * read gets a minimal open answer. Every argv is logged.
 */
const fakeGh = (dir: string): string => `#!/bin/sh
printf '%s\\n' "$*" >> '${dir}/gh.log'
case "$*" in
  *"q=review-requested:@me"*) /bin/cat '${dir}/review.json' ;;
  *"q=involves:@me"*) /bin/cat '${dir}/search.json' ;;
  *"-f owner=cli -f name=cli"*) /bin/cat '${dir}/detail.json' ;;
  *"rateLimit{cost remaining resetAt}"*) echo '{"data":{"rateLimit":{"cost":1,"remaining":4999,"resetAt":"2099-01-01T00:00:00Z"},"p0":{"pullRequest":{"state":"OPEN","updatedAt":"2026-11-30T10:00:00Z","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","reviewDecision":"APPROVED","body":"","commits":{"nodes":[{"commit":{"oid":"abc","statusCheckRollup":{"state":"SUCCESS","contexts":{"checkRunCountsByState":[{"state":"SUCCESS","count":1}],"statusContextCountsByState":[],"nodes":[{"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"SUCCESS"}]}}}}]},"comments":{"totalCount":0,"nodes":[]},"reviews":{"totalCount":0,"nodes":[]}}}}}' ;;
  *"additions deletions changedFiles mergeable"*) /bin/cat '${dir}/stats.json' ;;
  *"/files?"*) /bin/cat '${dir}/files.json' ;;
  "pr list --head feature-login"*) echo '[{"number":15108,"url":"${OPEN_URL}","title":"${OPEN_TITLE}","state":"OPEN","isDraft":false}]' ;;
  "pr list"*) echo '[]' ;;
  "auth status"*) exit 0 ;;
  "repo view"*) echo '{"nameWithOwner":"cli/cli","defaultBranchRef":{"name":"trunk"}}' ;;
  *) echo "stub gh: unexpected $*" >&2; exit 2 ;;
esac
`

/** The fixtures, a review search answering with the first two rows, a git project on a feature branch, and the stub gh. */
const seedViewerHome = async (homeRoot: string): Promise<{ readonly hostPathPrefix: string }> => {
  const stub = join(homeRoot, 'prv-gh')
  const bin = join(stub, 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'gh'), fakeGh(stub))
  await chmod(join(bin, 'gh'), 0o755)
  for (const [from, to] of [
    ['search-cli.json', 'search.json'],
    ['review-cli.json', 'review.json'],
    ['stats-cli.json', 'stats.json'],
    ['detail-cli-15108.json', 'detail.json'],
    ['files-cli-9000.json', 'files.json'],
  ] as const)
    await copyFile(new URL(from, FIXTURES), join(stub, to))
  const project = join(homeRoot, 'prv-project')
  await mkdir(project, { recursive: true })
  execFileSync('git', ['init', '--quiet', '-b', 'feature-login'], { cwd: project })
  await registerScratchWorkspace(homeRoot, await realpath(project))
  return { hostPathPrefix: bin }
}

Given('the pull-request-viewer composition with a stub gh is booted', async ({ page }: { page: Page }) => {
  const profile = await bootComposedPluginProfile({
    packageIds: ['@dshfiles/pull-request-viewer', '@dshfiles/pull-requests', '@dshfiles/command-palette'],
    profileLabel: 'pull-request-viewer',
    seedHome: seedViewerHome,
    seedKey: 'pull-request-viewer-v1',
  })
  await visitIsolatedPluginProfile(page, profile)
})

When('{string} is opened from the command palette', async ({ page }: { page: Page }, label: string) => {
  await page.keyboard.press('Meta+Shift+P')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('combobox').fill(label)
  await palette
    .getByRole('option', { name: new RegExp(`^${label}`, 'u') })
    .first()
    .click()
})

const viewerPage = (page: Page) => page.locator('[data-pull-request-page]').filter({ visible: true })

Then('the list groups the pull requests under Review requested and Others', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'pull-request-viewer-groups', async () => {
    await expect(viewerPage(page).getByRole('heading', { name: 'Pull requests', level: 1 })).toBeVisible()
    await expect(viewerPage(page).getByRole('region', { name: 'Review requested' }).getByRole('listitem')).toHaveCount(2, { timeout: 30_000 })
    await expect(viewerPage(page).getByRole('region', { name: 'Others' }).getByRole('listitem')).toHaveCount(6)
  })
})

When('the pull request {string} is opened', async ({ page }: { page: Page }, title: string) => {
  await viewerPage(page)
    .getByRole('button', { name: new RegExp(title, 'u') })
    .click()
})

const detail = (page: Page) => page.locator(`[data-pull-request-detail="${OPEN_URL}"]`).filter({ visible: true })

Then('its Summary shows the description, the approving reviewer and the checks', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'pull-request-viewer-summary', async () => {
    await expect(detail(page).getByRole('heading', { name: OPEN_TITLE, level: 2 })).toBeVisible({ timeout: 30_000 })
    await expect(detail(page).getByRole('tab', { name: 'Summary', selected: true })).toBeVisible()
    await expect(detail(page).getByText('tidy-dev', { exact: true })).toBeVisible()
    await expect(detail(page).getByText('All checks have passed').first()).toBeVisible()
  })
})

Then('its Code view lists the changed files', async ({ page }: { page: Page }) => {
  await detail(page).getByRole('tab', { name: 'Code' }).click()
  await recordAssertion(page, 'pull-request-viewer-code', async () => {
    await expect(detail(page).getByRole('navigation', { name: 'Changed files' }).getByRole('button')).toHaveCount(4, { timeout: 30_000 })
  })
  await finishJourneyAssertions(page)
})

Given('a thread is started in the pull-request-viewer project', async ({ page }: { page: Page }) => {
  await expect(page.getByRole('button', { name: /^Choose (?:project|workspace)$/u })).toHaveText('prv-project')
  // No model provider is configured: the turn fails at once, which still creates the thread in the project.
  await sendMessage(page, 'Shorten the login token lifetime')
})

/** A composition with a thread panel opens the view from the palette; one without it keeps the header's view tabs. */
When("the thread's Pull request view is opened", async ({ page }: { page: Page }) => {
  const tabs = page.locator('[data-conversation-tabs]')
  if ((await tabs.count()) > 0) {
    await tabs.getByRole('tab', { name: 'Pull request', exact: true }).click()
    return
  }
  await page.keyboard.press('Meta+Shift+P')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('combobox').fill('pull request')
  await palette.getByRole('option', { name: /^Show this thread’s pull request/u }).click()
})

const threadView = (page: Page) => page.locator('[data-thread-pull-request-view]').filter({ visible: true })

Then("it offers the open pull request of the thread's branch", async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'pull-request-viewer-branch-suggestion', async () => {
    await expect(threadView(page).getByText('No pull request linked to this thread')).toBeVisible({ timeout: 30_000 })
    await expect(threadView(page).getByText('Open pull request for feature-login')).toBeVisible({ timeout: 30_000 })
  })
})

When('that pull request is linked to the thread', async ({ page }: { page: Page }) => {
  await threadView(page).getByRole('button', { name: 'Link #15108 to this thread' }).click()
})

Then('the thread view shows it in the same detail as the Pull requests page', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'pull-request-viewer-thread-detail', async () => {
    const shown = threadView(page).locator(`[data-pull-request-detail="${OPEN_URL}"]`)
    await expect(shown.getByRole('heading', { name: OPEN_TITLE, level: 2 })).toBeVisible({ timeout: 30_000 })
    await expect(shown.getByRole('button', { name: /Unlink/u })).toBeVisible()
    await expect(shown.getByRole('tab', { name: 'Timeline' })).toBeVisible()
  })
  await finishJourneyAssertions(page)
})
