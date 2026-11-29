import { ThreadListFilter } from '../thread-list-filter.js'
import { expect, test, type Page, type Request } from '@playwright/test'
import { openGlobalPanel } from '../plugin-view-names.js'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { After, Then, When } from '../bdd.js'
import { finishJourneyAssertions, openSettingsDialog, recordAssertion, settingsNavEntry, settingsPage } from '../steps.js'
import { confirmFolderSetupStep, createScratchDirectory, openComposerLocation, selectModelForNewThread } from '../threads.js'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { withUnknownProperties } from '../../../packages/dshx/src/schema.js'
import { ThreadSidebarJourney } from '../thread-list-grouping.js'

interface ThreadRepository {
  readonly temporaryRoot: string
  readonly repositoryPath: string
  readonly threadsPath: string
  readonly baseCommitId: string
  readonly releaseCommitId: string
}

interface HeldDestinationLookup {
  readonly wasRequested: () => boolean
  readonly release: () => void
}

const repositories = new WeakMap<Page, ThreadRepository>()
const plainFolders = new WeakMap<Page, string>()
const divergentCheckouts = new WeakMap<Page, { readonly checkoutCommitId: string; readonly featureCommitId: string }>()
const existingSharedThreads = new WeakMap<Page, string>()
const configuredBaseThreads = new WeakMap<Page, { readonly name: string; readonly commitId: string }>()
/** The thread workspace the New thread screen last provisioned; a started thread's header no longer names it. */
const provisionedThreads = new WeakMap<Page, string>()
/** A blank thread whose next visit must find a draft persisted by a previous one. */
const rememberedBlankThreads = new WeakMap<Page, string>()
/** The thread workspaces that existed just before the draft was sent; its send must add none. */
const beforeSendNames = new WeakMap<Page, string>()
const heldDestinationLookups = new WeakMap<Page, HeldDestinationLookup>()
const firstSendMainTabTransitions = new WeakMap<Page, { readonly sourceSessionId: string; readonly destinationSessionId: string }>()
const heldDestinationLookupFor = (page: Page): HeldDestinationLookup => {
  const lookup = heldDestinationLookups.get(page)
  if (lookup === undefined) throw new Error('No held New thread destination lookup exists for this page.')
  return lookup
}
const newThreadComposerName = /^Describe what you want to build, \/ commands, @ files or (?:threads|sessions)$/u
const threadComposerName = /^Message or run a task, \/ commands, @ files or (?:threads|sessions)$/u
const threadComposer = (page: Page) => page.getByRole('textbox', { name: threadComposerName, exact: true })
const attachmentFixtures = fileURLToPath(new URL('../../fixtures/attachments/', import.meta.url))
const newThreadComposer = (page: Page) => page.getByRole('textbox', { name: newThreadComposerName, exact: true })
const destinationRequestSchema = withUnknownProperties({
  method: Schema.String.check(Schema.isPattern(/\/destination$/u)),
  payload: withUnknownProperties({ input: withUnknownProperties({ workspaceId: Schema.String }) }),
  rpcId: Schema.String,
})
const batchRequestSchema = withUnknownProperties({
  entries: Schema.Array(withUnknownProperties({ id: Schema.Union([Schema.String, Schema.Number]), endpoint: Schema.String })),
})
/** Read calls share the `/api/dshx-batch` route, one NDJSON line per entry; a call left unanswered retries on its own route. */
const batchedDestinationIds = (request: Request): readonly (string | number)[] => {
  if (!request.url().endsWith('/api/dshx-batch')) return []
  const batch = Schema.decodeUnknownOption(batchRequestSchema)(request.postDataJSON())
  return Option.isNone(batch) ? [] : batch.value.entries.filter(entry => entry.endpoint.endsWith('/destination')).map(entry => entry.id)
}
const removeComposerAttachment = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const expectDraftAndAttachments = async (page: Page, text: string): Promise<void> => {
  await expect(newThreadComposer(page)).toHaveText(text)
  await expect(removeComposerAttachment(page, 'Remove image red.png')).toBeVisible()
  await expect(removeComposerAttachment(page, 'Remove file note.txt')).toBeVisible()
}

const jjAt = (cwd: string, home: string, args: readonly string[]): string => {
  const result = spawnSync(process.env.JJ_TEST_EXECUTABLE ?? 'jj', ['--color=never', '--no-pager', ...args], {
    cwd,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      JJ_USER: 'JJ Integration E2E',
      JJ_EMAIL: 'jj-integration-e2e@example.invalid',
    },
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
    shell: false,
    timeout: 20_000,
  })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`Disposable JJ fixture command failed (${String(result.status)}): ${result.stderr}`)
  return result.stdout
}

const commitIdAt = (repositoryPath: string, home: string, revset: string): string =>
  jjAt(repositoryPath, home, ['--ignore-working-copy', 'log', '--no-graph', '-r', revset, '-T', 'commit_id']).trim()

const commitIdOf = (repository: ThreadRepository, revset: string): string => commitIdAt(repository.repositoryPath, repository.temporaryRoot, revset)

const changeIdOf = (repository: ThreadRepository, revset: string): string =>
  jjAt(repository.repositoryPath, repository.temporaryRoot, ['--ignore-working-copy', 'log', '--no-graph', '-r', revset, '-T', 'change_id.short(12)']).trim()

const descriptionOf = (repository: ThreadRepository, revset: string): string =>
  jjAt(repository.repositoryPath, repository.temporaryRoot, [
    '--ignore-working-copy',
    'log',
    '--no-graph',
    '-r',
    revset,
    '-T',
    'description.first_line()',
  ]).trim()

const spareRecords = Schema.Record(Schema.String, Schema.String)

/** Workspaces the Host keeps checked out ahead of the next New thread; they are not a thread the journey asked for. */
const prewarmedSpareNames = (repository: ThreadRepository): readonly string[] => {
  const file = join(repository.threadsPath, '.dshfiles-spare-workspaces.json')
  if (!existsSync(file)) return []
  try {
    // The Host records a spare when it is ready; a half-written record must not fail a workspace assertion.
    const parsed = Schema.decodeUnknownOption(spareRecords)(JSON.parse(readFileSync(file, 'utf8')))
    return Option.isSome(parsed) ? Object.values(parsed.value) : []
  } catch {
    return []
  }
}

/** A provisioned thread can itself be recorded as this project's spare, so a journey names what it still expects. */
const workspaceNames = (repository: ThreadRepository, keep: readonly string[] = []): readonly string[] => {
  const spares = new Set(prewarmedSpareNames(repository).filter(name => !keep.includes(name)))
  return jjAt(repository.repositoryPath, repository.temporaryRoot, ['--ignore-working-copy', 'workspace', 'list'])
    .split('\n')
    .filter(line => line.includes(':'))
    .map(line => line.slice(0, line.indexOf(':')))
    .filter(name => !spares.has(name))
    .sort()
}

const threadFolders = async (repository: ThreadRepository): Promise<readonly string[]> =>
  (await readdir(repository.threadsPath)).filter(name => name.startsWith('thread-'))

const provisionedThreadName = (page: Page): string => {
  const threadName = provisionedThreads.get(page)
  if (threadName === undefined) throw new Error('No thread workspace was provisioned from the New thread screen.')
  return threadName
}

/** A Land row is titled by its thread (b:212a); its workspace folder rides on a data attribute. */
/** The title the rebase journeys give their thread; Land rows and dialogs name the thread by it (b:212a). */
const REBASE_THREAD_TITLE = 'jj integration rebase e2e thread'

const threadRow = (page: Page) => page.getByRole('listitem').filter({ has: page.locator(`[data-workspace-name="${provisionedThreadName(page)}"]`) })

const createRepository = async (page: Page, temporaryParent = tmpdir()): Promise<ThreadRepository> => {
  const temporaryRoot = await realpath(await mkdtemp(join(temporaryParent, 'dshx-jj-integration-e2e-')))
  const repositoryPath = join(temporaryRoot, 'repo')
  await mkdir(repositoryPath)
  try {
    jjAt(repositoryPath, temporaryRoot, ['git', 'init', '--no-colocate'])
    await writeFile(join(repositoryPath, 'README.md'), 'base\n')
    jjAt(repositoryPath, temporaryRoot, ['describe', '--message', 'Base fixture'])
    jjAt(repositoryPath, temporaryRoot, ['bookmark', 'create', 'main', '--revision', '@'])
    jjAt(repositoryPath, temporaryRoot, ['new'])
    await writeFile(join(repositoryPath, 'release.txt'), 'release\n')
    jjAt(repositoryPath, temporaryRoot, ['describe', '--message', 'Release fixture'])
    jjAt(repositoryPath, temporaryRoot, ['bookmark', 'create', 'release', '--revision', '@'])
    jjAt(repositoryPath, temporaryRoot, ['new', 'main'])
    const repository: ThreadRepository = {
      temporaryRoot,
      repositoryPath,
      threadsPath: join(temporaryRoot, 'repo-threads'),
      baseCommitId: commitIdAt(repositoryPath, temporaryRoot, 'main'),
      releaseCommitId: commitIdAt(repositoryPath, temporaryRoot, 'release'),
    }
    repositories.set(page, repository)
    return repository
  } catch (error) {
    await rm(temporaryRoot, { recursive: true, force: true })
    throw error
  }
}

const repositoryFor = (page: Page): ThreadRepository => {
  const repository = repositories.get(page)
  if (repository === undefined) throw new Error('The disposable jj repository was not created for this scenario.')
  return repository
}

/**
 * The checkout the journey's thread actually runs in, ready for another journey to seed working-copy changes there.
 * An isolated thread workspace wins; a thread that stayed in the project checkout returns that checkout instead. A
 * git-only repository has no jj workspaces, so its thread is the git worktree beside the checkout.
 */
export const threadWorkspacePathFor = (page: Page): string => {
  const repository = repositoryFor(page)
  if (!existsSync(join(repository.repositoryPath, '.jj')))
    return gitWorktreePaths(repository).find(path => path !== repository.repositoryPath) ?? repository.repositoryPath
  const threadName = workspaceNames(repository).find(name => name !== 'default')
  return threadName === undefined ? repository.repositoryPath : join(repository.threadsPath, threadName)
}

const projectButton = (page: Page) => page.getByRole('button', { name: /^Choose (?:project|workspace)$/u })
/**
 * The thread workspace a New thread draft runs in. rich-composer's project chip names the project only (b:212a) and
 * carries the folder on `data-thread-workspace`; the stock composer, which isolated compositions boot, still reads
 * "repo · thread-xxxxxx". Undefined while the draft stays in the project.
 */
const draftThreadWorkspace = async (page: Page): Promise<string | undefined> => {
  const segment = page.locator('[data-run-segment="project"][data-thread-workspace]').filter({ visible: true }).first()
  if ((await segment.count()) > 0) {
    await expect(projectButton(page), 'The project chip names the project, not its thread workspace').toHaveText('repo')
    return (await segment.getAttribute('data-thread-workspace')) ?? undefined
  }
  return /^repo · (thread-[\w-]+)$/.exec(((await projectButton(page).textContent()) ?? '').trim())?.[1]
}
const expectDraftThreadWorkspace = async (page: Page, expected: RegExp | string | undefined): Promise<void> => {
  await expect
    .poll(() => draftThreadWorkspace(page), { timeout: 15_000 })
    .toEqual(expected instanceof RegExp ? expect.stringMatching(expected) : expected)
}
/** The thread header's workspace control: "Own workspace", its folder on `data-workspace-name`. */
const ownWorkspaceControl = (page: Page, threadName?: string) =>
  page.locator(threadName === undefined ? '[data-workspace-place="own"][data-workspace-name]' : `[data-workspace-place="own"][data-workspace-name="${threadName}"]`)
const dismissGetStartedDialog = async (page: Page): Promise<void> => {
  const dialog = page.getByRole('dialog', { name: 'Get started', exact: true })
  if (!(await dialog.isVisible())) return
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toBeHidden()
}
/**
 * The composer's Workspace picker: "Workspace: Own workspace from main" or "Workspace: In the project". It waits in the
 * location chip's panel (council round 16 C1), so it is found while hidden; a click or a visibility check opens the panel.
 */
const workspaceToggle = (page: Page) => page.getByRole('button', { name: /^Workspace: /, includeHidden: true })
const expectOwnWorkspace = (page: Page, own: boolean, bookmark?: string) =>
  expect(workspaceToggle(page)).toHaveAccessibleName(
    own ? (bookmark === undefined ? /^Workspace: Own workspace/ : `Workspace: Own workspace from ${bookmark}`) : 'Workspace: In the project',
  )
const chooseWorkspace = async (page: Page, choice: 'Own workspace' | 'In the project'): Promise<void> => {
  // The destination bar can remount while a new thread settles on its project, which closes an open menu: reopen it.
  await expect(async () => {
    if ((await page.getByRole('option', { name: new RegExp(`^${choice}`) }).count()) === 0) {
      await openComposerLocation(page)
      await workspaceToggle(page).click()
    }
    await page.getByRole('option', { name: new RegExp(`^${choice}`) }).click({ timeout: 3_000 })
  }).toPass({ timeout: 20_000 })
}
/**
 * The sidebar's thread list. The rail shows it under its Threads destination only, and a step that set up an account
 * leaves the rail on Settings, so a user (and this journey) picks Threads first.
 */
const threadList = async (page: Page) => {
  const railThreads = page.getByRole('navigation', { name: 'Destinations', exact: true }).getByRole('tab', { name: 'Threads', exact: true })
  if ((await railThreads.count()) > 0 && (await railThreads.getAttribute('aria-selected')) !== 'true') await railThreads.click()
  return page.getByRole('region', { name: 'Threads', exact: true })
}

/**
 * Settings › Thread workspaces is the page settings-shell generates from jj-integration's settings; its
 * `isolateByDefault` switch decides whether a New thread starts in its own jj workspace. Closing Settings returns to
 * the screen it was opened from.
 */
const setIsolateByDefault = async (page: Page, isolate: boolean): Promise<void> => {
  await openSettingsDialog(page)
  await settingsNavEntry(page, 'Thread workspaces').click()
  const isolateByDefault = page.locator('[data-settings-namespace="jj-integration"] [data-setting-path="isolateByDefault"]').getByRole('switch')
  if ((await isolateByDefault.getAttribute('aria-checked')) !== String(isolate)) await isolateByDefault.click()
  await expect(isolateByDefault).toHaveAttribute('aria-checked', String(isolate))
  await closeSettings(page)
}

const closeSettings = async (page: Page): Promise<void> => {
  // Beside main-tabs, Settings is a tab like any other: the next step leaves it by opening a thread.
  if ((await page.getByRole('tablist', { name: 'Open views', exact: true }).count()) > 0) return
  const settings = settingsPage(page)
  await page.keyboard.press('Escape')
  // settings-shell draws its own close button in the stage.
  if (await settings.isVisible())
    await settings
      .getByRole('button', { name: /^Close/u })
      .first()
      .click()
  await expect(settings).toBeHidden()
}

const rebaseButton = (page: Page) => page.getByRole('button', { name: 'Land this thread on main', exact: true })
/** Both Land buttons of the header's workspace control ask first: the dialog lists the revisions, then one confirm lands. */
const confirmLand = async (page: Page): Promise<void> => {
  await page.getByRole('alertdialog').getByRole('button', { name: 'Land on main', exact: true }).click()
}
/**
 * Round three item 27: a clean Land confirms with the header's "✓ Landed", which nothing covers, and the closed
 * dialog leaves focus on the composer (or the Land that opened it), never on the page.
 */
const expectLandConfirmedInHeader = async (page: Page): Promise<void> => {
  const landed = page.locator('[data-workspace-landed]').first()
  await expect(landed).toBeVisible()
  const box = await landed.boundingBox()
  if (box === null) throw new Error('The header "Landed" mark has no layout box.')
  const uncovered = await page.evaluate(
    point => document.elementFromPoint(point.x, point.y)?.closest('[data-workspace-landed], [data-workspace-place]') !== null,
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  )
  expect(uncovered).toBe(true)
  await expect.poll(() => page.evaluate(() => document.activeElement !== null && document.activeElement !== document.body)).toBe(true)
}
/** The same land action, one click from the answer: the row the newest completed turn renders. */
const turnEndIntegrateOffer = (page: Page) => page.getByTestId('jj-inline-integrate-offer')
/** The one header control: it names a thread workspace, or the shared checkout the thread runs in. */
const workspaceControl = (page: Page) => page.getByRole('button', { name: /^(?:Own workspace actions$|Workspace actions for )/ })
const workspaceMenu = (page: Page) => page.locator('[data-slot="popover-content"]')

/** The menu closes on every action, so a step that asserts inside it opens it first. */
const openWorkspaceMenu = async (page: Page): Promise<void> => {
  if (await page.getByRole('button', { name: 'Open thread workspaces in side panel', exact: true }).isVisible()) return
  await workspaceControl(page).click()
  await expect(page.getByRole('button', { name: 'Open thread workspaces in side panel', exact: true })).toBeVisible()
}

/**
 * The thread name is the workspace's directory under `repo-threads`; the project segment carries it on
 * `data-thread-workspace` while its chip reads `repo` (b:212a). Under load the picker re-renders through its empty
 * "Choose project" label while the provisioned workspace registers, so it is read once it settles on a thread workspace.
 */
const currentThreadName = async (page: Page): Promise<string> => {
  let threadName: string | undefined
  await expect(async () => {
    const label = ((await projectButton(page).textContent()) ?? '').trim()
    threadName = /^thread-[\w-]+$/.exec((await draftThreadWorkspace(page)) ?? '')?.[0]
    expect(threadName, `The New thread project is not a thread workspace: ${label}`).toBeDefined()
  }).toPass({ timeout: 15_000 })
  if (threadName === undefined) throw new Error('The New thread project never settled on a thread workspace.')
  return threadName
}

/** A started thread names its workspace in the conversation header, once the New thread composer is gone. */
const currentHeaderThreadName = async (page: Page): Promise<string> => {
  const header = ownWorkspaceControl(page).filter({ visible: true }).first()
  await expect(header).toBeVisible({ timeout: 30_000 })
  await expect(header).toHaveAccessibleName('Own workspace actions')
  const label = await header.getAttribute('data-workspace-name')
  const threadName = /^thread-[\w-]+$/.exec(label ?? '')?.[0]
  if (threadName === undefined) throw new Error(`The thread header does not name a thread workspace: ${label ?? ''}`)
  return threadName
}

const chooseProjectPath = async (page: Page, path: string): Promise<void> => {
  await dismissGetStartedDialog(page)
  await projectButton(page).click()
  const picker = page.getByRole('dialog', { name: 'Choose a project', exact: true })
  const search = picker.getByRole('textbox', { name: 'Search projects or enter a folder path', exact: true })
  await search.fill(path)
  await search.press('Enter')
  await expect(picker.locator('p').filter({ hasText: path }).first()).toBeVisible()
  await picker.getByRole('button', { name: 'Select this folder', exact: true }).click()
  await confirmFolderSetupStep(page, path)
  await expect(picker).toBeHidden()
}

When('a disposable jj repository is chosen as the New thread project', async ({ page }: { page: Page }) => {
  const repository = await createRepository(page)
  await chooseProjectPath(page, repository.repositoryPath)
  await expect(projectButton(page)).toHaveText('repo')
})

When(
  'a disposable jj repository with a conflicted {string} bookmark is chosen as the New thread project',
  async ({ page }: { page: Page }, bookmark: string) => {
    const repository = await createRepository(page)
    const inRepository = (args: readonly string[]) => jjAt(repository.repositoryPath, repository.temporaryRoot, args)
    inRepository(['bookmark', 'create', bookmark, '--revision', 'main'])
    const operation = inRepository(['--ignore-working-copy', 'op', 'log', '--limit', '1', '--no-graph', '--template', 'self.id()']).trim()
    inRepository(['bookmark', 'set', bookmark, '--revision', 'release'])
    inRepository(['--at-op', operation, 'bookmark', 'set', bookmark, '--revision', '@'])
    await chooseProjectPath(page, repository.repositoryPath)
    await expect(projectButton(page)).toHaveText('repo')
  },
)

When('a disposable jj repository with a {string} bookmark is chosen as the New thread project', async ({ page }: { page: Page }, bookmark: string) => {
  const repository = await createRepository(page)
  const inRepository = (args: readonly string[]) => jjAt(repository.repositoryPath, repository.temporaryRoot, args)
  // Its own commit above main, so a workspace started from it is told apart from one started from main.
  inRepository(['new', 'main'])
  await writeFile(join(repository.repositoryPath, `${bookmark}.txt`), `${bookmark}\n`)
  inRepository(['describe', '--message', `${bookmark} fixture`])
  inRepository(['bookmark', 'create', bookmark, '--revision', '@'])
  inRepository(['new', 'main'])
  await chooseProjectPath(page, repository.repositoryPath)
  await expect(projectButton(page)).toHaveText('repo')
})

/** Settings › Projects (workspace-folder-picker) with this scenario's project picked; jj-integration draws its Main branch region. */
const projectMainBranchRegion = async (page: Page) => {
  const settings = settingsPage(page)
  if (!(await settings.isVisible())) await openSettingsDialog(page)
  await settingsNavEntry(page, 'Projects').click()
  const repository = repositoryFor(page)
  await settings.getByRole('radiogroup', { name: 'Projects', exact: true }).getByRole('radio', { name: new RegExp(`^repo\\s*${repository.repositoryPath.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u') })
    .check()
  return settings.getByRole('region', { name: 'Main branch', exact: true })
}

When('{string} is chosen as the project\'s main branch in Settings › Projects', async ({ page }: { page: Page }, bookmark: string) => {
  const region = await projectMainBranchRegion(page)
  const choice = region.getByRole('combobox', { name: 'Main branch of repo', exact: true })
  // The Host resolves the project's own default before the field is offered.
  await expect(choice).toHaveText(/^Automatic \(main\)/u)
  await expect(choice).toBeEnabled()
  await choice.click()
  await page.getByRole('option', { name: bookmark, exact: true }).click()
})

Then('Settings › Projects shows the project using {string}, chosen here', async ({ page }: { page: Page }, bookmark: string) => {
  const region = await projectMainBranchRegion(page)
  await recordAssertion(page, 'jj-integration-project-main-branch-chosen-in-settings', async () => {
    await expect(region.getByRole('combobox', { name: 'Main branch of repo', exact: true })).toHaveText(bookmark)
    await expect(region.getByText(`Using ${bookmark}`, { exact: true })).toBeVisible()
    await expect(region.getByText('Chosen here', { exact: true })).toBeVisible()
    await expect(region.getByRole('alert')).toHaveCount(0)
  })
})

When('Settings › Projects is closed', async ({ page }: { page: Page }) => {
  await closeSettings(page)
})

Then('the New thread workspace starts from the project\'s main branch {string}', async ({ page }: { page: Page }, bookmark: string) => {
  const repository = repositoryFor(page)
  const threadName = provisionedThreadName(page)
  const expectedParent = commitIdOf(repository, bookmark)
  await recordAssertion(page, 'jj-integration-project-main-branch-starts-new-thread-workspaces', async () => {
    expect(expectedParent).not.toBe(repository.baseCommitId)
    await expectOwnWorkspace(page, true, bookmark)
    await expect.poll(() => workspaceNames(repository, [threadName])).toEqual(['default', threadName].sort())
    expect(commitIdOf(repository, `${threadName}@-`)).toBe(expectedParent)
  })
  await finishJourneyAssertions(page)
})

When('the {string} bookmark is picked in the destination bar and refused', async ({ page }: { page: Page }, bookmark: string) => {
  const refusal = page.getByText(`The bookmark "${bookmark}" is conflicted`, { exact: false })
  await openComposerLocation(page)
  await workspaceToggle(page).click()
  await page.getByPlaceholder('Search workspaces and bookmarks').fill(bookmark)
  await page.getByRole('option', { name: bookmark, exact: true }).click()
  await expect(refusal).toBeVisible()
})

Then('the refusal names how to recover and left no thread workspace', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-refused-destination-leaves-nothing', async () => {
    await expect(page.getByText(/Pick another bookmark in the destination bar/u)).toBeVisible()
    await expect(projectButton(page)).toHaveText('repo')
    expect(rawWorkspaceNames(repository)).toEqual([])
    expect(existsSync(repository.threadsPath) ? await threadFolders(repository) : []).toEqual([])
  })
})

When('the refusal keeps {string} as the revision of {string}', async ({ page }: { page: Page }, kept: string, bookmark: string) => {
  const repository = repositoryFor(page)
  const revision = commitIdOf(repository, kept).slice(0, 12)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: `Choose ${bookmark}’s revision…` }).click()
  const dialog = page.getByRole('alertdialog')
  await recordAssertion(page, 'jj-integration-conflicted-bookmark-waits-for-a-confirmed-choice', async () => {
    await expect(dialog.getByRole('radio')).toHaveCount(2)
    await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: 'Choose a revision' })).toBeDisabled()
    expect(rawWorkspaceNames(repository)).toEqual([])
    const box = await dialog.boundingBox()
    expect(box === null ? Number.POSITIVE_INFINITY : box.x + box.width).toBeLessThanOrEqual(390)
    for (const target of [dialog.getByRole('button', { name: 'Cancel' }), dialog.locator('label').first()]) {
      // Layout height, not the box: the dialog opens with a zoom, so its box is smaller until the animation ends.
      expect(await target.evaluate(element => (element instanceof HTMLElement ? element.offsetHeight : 0))).toBeGreaterThanOrEqual(44)
    }
  })
  await dialog.locator('label', { hasText: revision }).click()
  await page.screenshot({ path: test.info().outputPath('jj-integration-conflicted-bookmark-390.png'), animations: 'disabled' })
  await dialog.getByRole('button', { name: `Point ${bookmark} at ${revision}` }).click()
  await expect(dialog).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 800 })
})

Then('exactly one thread workspace exists on {string}', async ({ page }: { page: Page }, bookmark: string) => {
  const repository = repositoryFor(page)
  const threadName = await currentThreadName(page)
  await recordAssertion(page, 'jj-integration-one-workspace-after-refusal', async () => {
    await expect.poll(() => workspaceNames(repository, [threadName])).toEqual(['default', threadName].sort())
    await expect.poll(async () => (await threadFolders(repository)).filter(name => !prewarmedSpareNames(repository).includes(name))).toEqual([threadName])
    expect(commitIdOf(repository, `${threadName}@-`)).toBe(commitIdOf(repository, bookmark))
  })
  await finishJourneyAssertions(page)
})

const gitAt = (cwd: string, home: string, args: readonly string[]): string => {
  const result = spawnSync('git', args, {
    cwd,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: home,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'JJ Integration E2E',
      GIT_AUTHOR_EMAIL: 'jj-integration-e2e@example.invalid',
      GIT_COMMITTER_NAME: 'JJ Integration E2E',
      GIT_COMMITTER_EMAIL: 'jj-integration-e2e@example.invalid',
    },
    encoding: 'utf8',
    shell: false,
    timeout: 20_000,
  })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`Disposable git fixture command failed (${String(result.status)}): ${result.stderr}`)
  return result.stdout
}

/** A plain git repository with no `.jj`: jj-integration serves it through its git backend. */
const createGitRepository = async (page: Page): Promise<ThreadRepository> => {
  const temporaryRoot = await realpath(await mkdtemp(join(tmpdir(), 'dshx-jj-integration-git-e2e-')))
  const repositoryPath = join(temporaryRoot, 'repo')
  await mkdir(repositoryPath)
  try {
    gitAt(repositoryPath, temporaryRoot, ['init', '-q', '-b', 'main'])
    // The Host's git runs with the user's environment, so the identity it rebases with lives in the repository.
    gitAt(repositoryPath, temporaryRoot, ['config', 'user.name', 'JJ Integration E2E'])
    gitAt(repositoryPath, temporaryRoot, ['config', 'user.email', 'jj-integration-e2e@example.invalid'])
    await writeFile(join(repositoryPath, 'README.md'), 'base\n')
    gitAt(repositoryPath, temporaryRoot, ['add', '--all'])
    gitAt(repositoryPath, temporaryRoot, ['commit', '-q', '-m', 'Base fixture'])
    const baseCommitId = gitAt(repositoryPath, temporaryRoot, ['rev-parse', 'main']).trim()
    const repository: ThreadRepository = {
      temporaryRoot,
      repositoryPath,
      threadsPath: join(temporaryRoot, 'repo-threads'),
      baseCommitId,
      releaseCommitId: baseCommitId,
    }
    repositories.set(page, repository)
    return repository
  } catch (error) {
    await rm(temporaryRoot, { recursive: true, force: true })
    throw error
  }
}

const gitWorktreePaths = (repository: ThreadRepository): readonly string[] =>
  gitAt(repository.repositoryPath, repository.temporaryRoot, ['worktree', 'list', '--porcelain'])
    .split('\n')
    .filter(line => line.startsWith('worktree '))
    .map(line => line.slice('worktree '.length))

When('a disposable git-only repository is chosen as the New thread project', async ({ page }: { page: Page }) => {
  const repository = await createGitRepository(page)
  await chooseProjectPath(page, repository.repositoryPath)
  await expect(projectButton(page)).toHaveText('repo')
})

Then('the destination bar offers the main branch in the shared git checkout', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  // The run row's Workspace segment lists the branches a thread can start from, as it lists jj bookmarks.
  await recordAssertion(page, 'jj-integration-git-destination-starts-on-main', async () => {
    await openComposerLocation(page)
    await workspaceToggle(page).click()
    await expect(page.getByRole('option', { name: 'main', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
  })
  await recordAssertion(page, 'jj-integration-git-destination-defaults-to-the-shared-checkout', async () => {
    await expectOwnWorkspace(page, false)
    expect(gitWorktreePaths(repository)).toEqual([repository.repositoryPath])
    expect(existsSync(join(repository.repositoryPath, '.jj'))).toBe(false)
  })
})

Then('the New thread runs in its own git worktree on main', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  const threadName = await currentThreadName(page)
  const worktree = join(repository.threadsPath, threadName)
  await recordAssertion(page, 'jj-integration-git-thread-is-a-worktree-on-main', async () => {
    await expectOwnWorkspace(page, true, 'main')
    await expect.poll(() => gitWorktreePaths(repository)).toContain(worktree)
    expect(gitAt(worktree, repository.temporaryRoot, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe(`dsh/${threadName}`)
    expect(gitAt(worktree, repository.temporaryRoot, ['rev-parse', 'HEAD']).trim()).toBe(repository.baseCommitId)
    expect(existsSync(join(repository.repositoryPath, '.jj'))).toBe(false)
  })
  await finishJourneyAssertions(page)
})

When('the project is removed from the New thread picker', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await projectButton(page).click()
  const picker = page.getByRole('dialog', { name: 'Choose a project', exact: true })
  const remove = picker.getByRole('button', { name: 'Remove repo from known projects', exact: true })
  await expect(remove).toBeVisible()
  await expect(picker.getByRole('button', { name: 'Remove No folder from known projects', exact: true })).toHaveCount(0)
  await remove.click()
  const confirmation = page.getByRole('alertdialog')
  await expect(confirmation).toContainText('The folder and its files stay on disk.')
  await confirmation.getByRole('button', { name: 'Remove project', exact: true }).click({ noWaitAfter: true })
  await expect(remove).toHaveCount(0)
  expect(existsSync(repository.repositoryPath)).toBe(true)
})

Then('the project is no longer listed and its files remain on disk', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-project-registration-removed-files-kept', async () => {
    const repository = repositoryFor(page)
    await expect(
      page.getByRole('dialog', { name: 'Choose a project', exact: true }).getByRole('button', { name: 'Remove repo from known projects', exact: true }),
    ).toHaveCount(0)
    expect(existsSync(repository.repositoryPath)).toBe(true)
    expect(existsSync(join(repository.repositoryPath, '.jj'))).toBe(true)
  })
  await page.keyboard.press('Escape')
})

When('a disposable jj checkout based on {string} is chosen as the New thread project', async ({ page }: { page: Page }, bookmark: string) => {
  const repository = await createRepository(page)
  // Keep main behind a distinct, nonempty feature revision, and leave the project checkout on its child.
  jjAt(repository.repositoryPath, repository.temporaryRoot, ['bookmark', 'rename', 'release', bookmark])
  jjAt(repository.repositoryPath, repository.temporaryRoot, ['new', bookmark])
  const featureCommitId = commitIdOf(repository, bookmark)
  expect(featureCommitId).not.toBe(repository.baseCommitId)
  divergentCheckouts.set(page, { checkoutCommitId: commitIdOf(repository, '@'), featureCommitId })
  await chooseProjectPath(page, repository.repositoryPath)
  await expect(projectButton(page)).toHaveText('repo')
})

When('the existing shared-checkout thread is remembered', async ({ page }: { page: Page }) => {
  await expect(page.getByRole('button', { name: /^Workspace actions for / })).toBeVisible()
  const sessionId = new URL(page.url()).searchParams.get('thread')
  if (sessionId === null) throw new Error('The shared-checkout thread has no Session ID.')
  existingSharedThreads.set(page, sessionId)
})

Then('the untouched New chat offers configured main with workspace checked', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-configured-main-default-destination', async () => {
    await expect(newThreadComposer(page)).toBeEditable()
    await expect(newThreadComposer(page)).toHaveText('')
    await expect(projectButton(page)).toHaveText('repo')
    await expectOwnWorkspace(page, true, 'main')
    await expect(workspaceToggle(page)).toBeEnabled()
    // Turning isolation on prewarms a spare for the next thread; it is listed by jj before the Host records it as a
    // spare, so wait for that record instead of mistaking the spare for a workspace this untouched draft claimed.
    await expect.poll(() => workspaceNames(repositoryFor(page))).toEqual(['default'])
  })
})

Then('the submitted workspace starts from configured main instead of the checkout feature', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-first-send-parent-is-configured-main', async () => {
    await expect(newThreadComposer(page)).toHaveCount(0, { timeout: 45_000 })
    await expect(page.getByText('message sent during workspace preparation', { exact: true })).toBeVisible()
    const name = await currentHeaderThreadName(page)
    const parent = commitIdOf(repository, `${name}@-`)
    expect(parent).toBe(repository.baseCommitId)
    expect(parent).not.toBe(divergentCheckouts.get(page)?.featureCommitId)
    configuredBaseThreads.set(page, { name, commitId: commitIdOf(repository, `${name}@`) })
  })
})

Then('the submitted workspace starts from the explicitly picked feature bookmark', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-explicit-feature-first-send-parent', async () => {
    await expect(newThreadComposer(page)).toHaveCount(0, { timeout: 45_000 })
    await expect(page.getByText('message sent during workspace preparation', { exact: true })).toBeVisible()
    const name = await currentHeaderThreadName(page)
    expect(name).not.toBe(configuredBaseThreads.get(page)?.name)
    expect(commitIdOf(repository, `${name}@-`)).toBe(divergentCheckouts.get(page)?.featureCommitId)
  })
})

Then('existing threads and the feature checkout are unchanged', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  const checkout = divergentCheckouts.get(page)
  const configured = configuredBaseThreads.get(page)
  const sessionId = existingSharedThreads.get(page)
  if (checkout === undefined || configured === undefined || sessionId === undefined) throw new Error('The configured-base regression snapshots are missing.')
  await recordAssertion(page, 'jj-new-chat-preserves-existing-destinations', async () => {
    expect(commitIdOf(repository, 'default@')).toBe(checkout.checkoutCommitId)
    expect(commitIdOf(repository, 'default@-')).toBe(checkout.featureCommitId)
    expect(commitIdOf(repository, 'feature/fix')).toBe(checkout.featureCommitId)
    expect(commitIdOf(repository, 'main')).toBe(repository.baseCommitId)
    expect(commitIdOf(repository, `${configured.name}@`)).toBe(configured.commitId)
    // The row's hover actions cover its centre; activate the title at the unobstructed left edge.
    await (await threadList(page)).getByRole('button', { name: /background new thread e2e/u }).click({ position: { x: 24, y: 16 } })
    await expect.poll(() => new URL(page.url()).searchParams.get('thread')).toBe(sessionId)
    const header = page.getByRole('button', { name: /^Workspace actions for / })
    await expect(header).toBeVisible()
    // The shared-checkout header names its folder; the full path is its tooltip.
    await header.hover()
    await expect(page.getByRole('tooltip')).toHaveText(repository.repositoryPath)
  })
  await finishJourneyAssertions(page)
})

When('a disposable jj repository is chosen by its home-relative path', async ({ page }: { page: Page }) => {
  await dismissGetStartedDialog(page)
  await projectButton(page).click()
  const picker = page.getByRole('dialog', { name: 'Choose a project', exact: true })
  const search = picker.getByRole('textbox', { name: 'Search projects or enter a folder path', exact: true })
  await search.fill('~')
  const homePathLabel = picker.locator('p').filter({ hasText: /^\// }).first()
  await expect(homePathLabel).toBeVisible()
  await expect(picker.getByRole('alert')).toHaveCount(0)
  const homePath = (await homePathLabel.textContent())?.trim()
  if (!homePath) throw new Error('The project picker did not expose its Host home path.')
  const repository = await createRepository(page, homePath)
  const homeRelativeRepositoryPath = join(homePath, basename(repository.temporaryRoot), 'repo')
  await search.fill(`~/${basename(repository.temporaryRoot)}/repo`)
  await search.press('Enter')
  await expect(picker.locator('p').filter({ hasText: homeRelativeRepositoryPath }).first()).toBeVisible()
  await picker.getByRole('button', { name: 'Select this folder', exact: true }).click()
  await confirmFolderSetupStep(page, homeRelativeRepositoryPath)
  await expect(picker).toBeHidden()
  await expect(projectButton(page)).toHaveText('repo')
})

When('the New thread composer has a draft {string} with an image and a file attached', async ({ page }: { page: Page }, text: string) => {
  await newThreadComposer(page).fill(text)
  await page.locator('[data-composer-card] input[type="file"]').setInputFiles([join(attachmentFixtures, 'red.png'), join(attachmentFixtures, 'note.txt')])
  await expect(removeComposerAttachment(page, 'Remove image red.png')).toBeVisible()
  await expect(removeComposerAttachment(page, 'Remove file note.txt')).toBeVisible()
})

Then('the composer keeps draft {string} with its image and file in the isolated workspace', async ({ page }: { page: Page }, text: string) => {
  await recordAssertion(page, 'jj-integration-isolated-draft-keeps-attachments', () => expectDraftAndAttachments(page, text))
})

Then('the composer keeps draft {string} with its image and file in the shared checkout', async ({ page }: { page: Page }, text: string) => {
  await recordAssertion(page, 'jj-integration-shared-draft-keeps-attachments', () => expectDraftAndAttachments(page, text))
})

When('the New thread composer draft is cleared', async ({ page }: { page: Page }) => {
  await newThreadComposer(page).fill('')
  await removeComposerAttachment(page, 'Remove image red.png').click()
  await removeComposerAttachment(page, 'Remove file note.txt').click()
  await expect(removeComposerAttachment(page, 'Remove image red.png')).toHaveCount(0)
  await expect(removeComposerAttachment(page, 'Remove file note.txt')).toHaveCount(0)
})

When('the New thread workspace toggle is turned on', async ({ page }: { page: Page }) => {
  await chooseWorkspace(page, 'Own workspace')
  await expectDraftThreadWorkspace(page, /^thread-/)
  provisionedThreads.set(page, await currentThreadName(page))
  // The switch makes DSH open a fresh blank Session in the new workspace; the thread must keep it instead of moving
  // back to the project checkout, so hold the state for a moment before trusting it.
  await expect(async () => {
    await page.waitForTimeout(2_000)
    await expectDraftThreadWorkspace(page, provisionedThreadName(page))
    await expectOwnWorkspace(page, true)
  }).toPass({ timeout: 10_000 })
})

When('the New thread workspace toggle is turned off', async ({ page }: { page: Page }) => {
  await chooseWorkspace(page, 'In the project')
  await expect(projectButton(page)).toHaveText('repo')
  await expectDraftThreadWorkspace(page, undefined)
})

When('the local Command Code model is selected for the New thread', async ({ page }: { page: Page }) => {
  await selectModelForNewThread(page, 'commandcode_work/gpt-6-luna')
})

When('the New thread workspace is kept in the shared checkout', async ({ page }: { page: Page }) => {
  const toggle = workspaceToggle(page)
  if ((await toggle.getAttribute('aria-label'))?.startsWith('Workspace: Own') === true) await chooseWorkspace(page, 'In the project')
  await expectOwnWorkspace(page, false)
})

When('the {string} bookmark is picked in the destination bar', async ({ page }: { page: Page }, bookmark: string) => {
  await openComposerLocation(page)
  await workspaceToggle(page).click()
  await page.getByPlaceholder('Search workspaces and bookmarks').fill(bookmark)
  await page.getByRole('option', { name: bookmark, exact: true }).click()
  await expectOwnWorkspace(page, true, bookmark)
  await expectDraftThreadWorkspace(page, /^thread-/)
})

When('No folder is chosen as the New thread project', async ({ page }: { page: Page }) => {
  await projectButton(page).click()
  const picker = page.getByRole('dialog', { name: 'Choose a project', exact: true })
  await expect(picker).toBeVisible()
  await picker.getByRole('option', { name: /^No folder/ }).click()
  await expect(picker).toBeHidden()
  await expect(projectButton(page)).toHaveText('No folder')
})

When('a message is sent in the thread workspace', async ({ page }: { page: Page }) => {
  const composer = page.getByRole('textbox', { name: newThreadComposerName, exact: true })
  // Choosing a project swaps the composer a moment after its button changes, and a send before that goes to the previous
  // project. A draft that survives the swap is in the composer the send will use.
  await expect(async () => {
    await composer.fill('jj integration rebase e2e thread\n\n[[title jj integration rebase e2e thread]]')
    await page.waitForTimeout(750)
    await expect(composer).toContainText('jj integration rebase e2e thread', { timeout: 1_000 })
  }).toPass({ timeout: 20_000 })
  await composer.press('Enter')
  await expect(page.getByRole('navigation', { name: /^(?:Thread|Session) hierarchy$/ })).toContainText('jj integration rebase e2e thread')
})

Then('the current thread header identifies its jj workspace', async ({ page }: { page: Page }) => {
  const threadName = provisionedThreadName(page)
  const indicator = ownWorkspaceControl(page, threadName)
  await expect(indicator).toBeVisible()
  await expect(indicator).toHaveAccessibleName('Own workspace actions')
  await expect(indicator).toHaveText(/^Own workspace/)
  await indicator.click()
  await expect(rebaseButton(page)).toBeVisible()
  await page.getByRole('button', { name: 'Open thread workspaces in side panel', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Workspaces', exact: true }).last()).toBeVisible()
  await expect(indicator).toBeVisible()
})

Then('the thread header names the shared project checkout', async ({ page }: { page: Page }) => {
  const indicator = page.getByRole('button', { name: /^Workspace actions for / })
  await expect(indicator).toBeVisible()
  await openWorkspaceMenu(page)
  await expect(workspaceMenu(page)).toContainText('This thread works in the project checkout')
})

When('the current thread workspace chip is hovered', async ({ page }: { page: Page }) => {
  // The menu stays open after a step read it, and an open menu suppresses the hover preview: close it first. Escape
  // dismisses the topmost layer, which can be the tooltip of the menu row that holds focus, so repeat it.
  await expect(async () => {
    if (await workspaceMenu(page).isVisible()) await page.keyboard.press('Escape')
    await expect(workspaceMenu(page)).toBeHidden({ timeout: 1_000 })
  }).toPass({ timeout: 10_000 })
  await ownWorkspaceControl(page, provisionedThreadName(page)).hover()
  await expect(page.getByRole('button', { name: 'Open thread workspaces in side panel', exact: true })).toBeHidden()
})

Then('the revision graph preview shows the thread and configured landmarks', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-revision-graph-hover-preview', async () => {
    await expect(page.getByRole('heading', { name: 'Revision graph', exact: true })).toBeVisible()
    const graph = page.locator('pre[aria-label="Revision graph"]')
    await expect(graph).toBeVisible()
    await expect(graph).toContainText('@')
    await expect(graph).toContainText('main')
    await expect(graph).toContainText('default@')
  })
  await finishJourneyAssertions(page)
})
When('a message is sent in the shared checkout', async ({ page }: { page: Page }) => {
  const composer = newThreadComposer(page)
  await composer.fill('jj integration shared checkout rebase e2e')
  await composer.press('Enter')
  await expect(page.getByRole('navigation', { name: /^(?:Thread|Session) hierarchy$/ })).toContainText('jj integration shared checkout rebase')
})

When('{string} is typed in the New thread composer', async ({ page }: { page: Page }, text: string) => {
  await page.getByRole('textbox', { name: newThreadComposerName, exact: true }).fill(text)
})

Then('the New thread composer contains {string}', async ({ page }: { page: Page }, text: string) => {
  await expect(workspaceToggle(page)).toBeEnabled()
  await expect(page.getByRole('textbox', { name: newThreadComposerName, exact: true })).toHaveText(text)
})

When('the carried draft is sent', async ({ page }: { page: Page }) => {
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await expect(page.getByRole('navigation', { name: /^(?:Thread|Session) hierarchy$/ })).toContainText('Draft handoff regression')
})

Then('the New thread composer is empty and no consumed draft remains stored', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-consumed-draft-does-not-return', async () => {
    await expect(workspaceToggle(page)).toBeEnabled()
    await expect(page.getByRole('textbox', { name: newThreadComposerName, exact: true })).toHaveText('')
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage)
          .filter(key => key.startsWith('dsh.conversation.'))
          .some(key => localStorage.getItem(key)?.includes('Draft handoff regression')),
      ),
    ).toBe(false)
  })
  await finishJourneyAssertions(page)
})

When('the blank thread is remembered for a saved draft', async ({ page }: { page: Page }) => {
  await expect(workspaceToggle(page)).toBeEnabled()
  const sessionId = new URL(page.url()).searchParams.get('thread')
  if (sessionId === null) throw new Error('The New thread session is not in the URL yet.')
  rememberedBlankThreads.set(page, sessionId)
})

Then('the remembered blank thread is no longer current', async ({ page }: { page: Page }) => {
  const remembered = rememberedBlankThreads.get(page)
  if (remembered === undefined) throw new Error('No blank thread was remembered.')
  await expect.poll(() => new URL(page.url()).searchParams.get('thread')).not.toBe(remembered)
})

When('the saved draft {string} is restored to the remembered thread', async ({ page }: { page: Page }, text: string) => {
  const sessionId = rememberedBlankThreads.get(page)
  if (sessionId === undefined) throw new Error('No blank thread was remembered for the saved draft.')
  await page.evaluate(
    ({ sessionId, text }) => {
      localStorage.setItem(`dsh.conversation.${sessionId}`, JSON.stringify({ draft: text }))
    },
    { sessionId, text },
  )
})

When('the disposable jj repository is chosen again as the New thread project', async ({ page }: { page: Page }) => {
  await chooseProjectPath(page, repositoryFor(page).repositoryPath)
})

Then('the project opens with its saved draft {string}', async ({ page }: { page: Page }, text: string) => {
  await recordAssertion(page, 'jj-integration-project-switch-keeps-saved-draft', async () => {
    await expect(projectButton(page)).toHaveText('repo')
    await expect.poll(() => new URL(page.url()).searchParams.get('thread')).toBe(rememberedBlankThreads.get(page))
    await expect(newThreadComposer(page)).toHaveText(text)
    await expect(page.getByText(/your draft stays in the previous thread/u)).toHaveCount(0)
  })
  await finishJourneyAssertions(page)
})

When('new threads start in the shared checkout by default', async ({ page }: { page: Page }) => {
  await setIsolateByDefault(page, false)
})

When('new threads start in their own jj workspace by default', async ({ page }: { page: Page }) => {
  await setIsolateByDefault(page, true)
})

When('a first message is sent from the shared checkout', async ({ page }: { page: Page }) => {
  const composer = page.getByRole('textbox', { name: newThreadComposerName, exact: true })
  await selectModelForNewThread(page, 'commandcode_work/gpt-6-luna')
  // The local fake provider uses this directive to make the generated thread name deterministic.
  await composer.fill('background new thread e2e\n\n[[title background new thread e2e]]')
  await composer.press('Enter')
  // The first send also creates the session and its workspace; on a loaded machine that outlasts the 15s default.
  await expect((await threadList(page)).getByRole('button', { name: /background new thread e2e/u })).toBeVisible({ timeout: 45_000 })
})

When('New thread is clicked in the sidebar', async ({ page }: { page: Page }) => {
  await (await threadList(page)).waitFor()
  await ThreadSidebarJourney.newThreadButton(page).click()
})

When('New thread is opened from the main-tabs plus page', async ({ page }: { page: Page }) => {
  await page.getByRole('button', { name: 'New tab', exact: true }).click()
  const startPage = page.getByRole('listbox', { name: 'Open in this tab', exact: true })
  await expect(startPage).toBeVisible()
  await startPage.getByRole('option', { name: 'New thread', exact: true }).click()
  await expect(newThreadComposer(page)).toBeVisible()
})

Then('the New thread composer opens before its workspace exists', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-new-thread-composer-opens-at-once', async () => {
    await expect(page.getByRole('textbox', { name: newThreadComposerName, exact: true })).toBeVisible({ timeout: 1_000 })
  })
})

/** The thread workspaces this disposable repository holds right now, working copies the Host adds ahead included. */
const rawWorkspaceNames = (repository: ThreadRepository): readonly string[] =>
  jjAt(repository.repositoryPath, repository.temporaryRoot, ['--ignore-working-copy', 'workspace', 'list'])
    .split('\n')
    .filter(line => line.includes(':'))
    .map(line => line.slice(0, line.indexOf(':')))
    .filter(name => name !== 'default')
    .sort()

/** The thread workspaces the draft has claimed, once the Host has one checked out for it. */
const waitForPreparedWorkspace = async (page: Page): Promise<void> => {
  await expect.poll(() => rawWorkspaceNames(repositoryFor(page)), { timeout: 45_000 }).not.toEqual([])
}

Then('the untouched New thread claims no jj workspace', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-untouched-new-thread-claims-nothing', async () => {
    await expect(newThreadComposer(page)).toBeEditable()
    await expect(projectButton(page)).toHaveText('repo')
    // The segment shows the destination the thread will take, not a workspace that exists yet.
    await expectOwnWorkspace(page, true, 'main')
    await expect(workspaceToggle(page)).toBeEnabled()
    // Give a claim that must not happen time to show up before trusting the jj workspace list.
    await page.waitForTimeout(2_000)
    expect(workspaceNames(repository)).toEqual(['default'])
  })
  await finishJourneyAssertions(page)
})

When('the New thread composer takes a draft {string}', async ({ page }: { page: Page }, text: string) => {
  const composer = newThreadComposer(page)
  await expect(composer).toBeEditable()
  await composer.click()
  await page.keyboard.type(text)
  await expect(composer).toHaveText(text)
})

Then('the prepared destination is a checked-out thread workspace', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-draft-prepares-the-thread-workspace', async () => {
    await waitForPreparedWorkspace(page)
    // Preparing a destination moves nothing: the New thread screen keeps the draft and no thread started.
    await expect(newThreadComposer(page)).toHaveText('typed before the thread has a workspace')
    await expect(page.getByRole('status', { name: /^thread-/ })).toHaveCount(0)
    expect(workspaceNames(repositoryFor(page))).toContain('default')
  })
  await finishJourneyAssertions(page)
})

Then('the New thread screen still shows that draft', async ({ page }: { page: Page }) => {
  await expect(newThreadComposer(page)).toHaveText('typed before the thread has a workspace')
  await openComposerLocation(page)
  await expect(workspaceToggle(page)).toBeVisible()
})

When('the prepared draft is sent', async ({ page }: { page: Page }) => {
  const composer = newThreadComposer(page)
  await selectModelForNewThread(page, 'commandcode_work/gpt-6-luna')
  beforeSendNames.set(page, rawWorkspaceNames(repositoryFor(page)).join(','))
  await composer.press('Enter')
})

Then('the thread runs in its prepared workspace', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-send-lands-in-the-prepared-workspace', async () => {
    await expect(newThreadComposer(page)).toHaveCount(0, { timeout: 45_000 })
    await expect(page.getByText('typed before the thread has a workspace', { exact: true })).toBeVisible()
    // The send moved into a workspace the draft had already claimed: it provisioned none of its own. (Another
    // workspace may still appear as the Host's spare for the next thread, which is not this send's destination.)
    expect((beforeSendNames.get(page) ?? '').split(',')).toContain(await currentHeaderThreadName(page))
  })
  await finishJourneyAssertions(page)
})

When('a message is submitted before the new thread workspace is ready', async ({ page }: { page: Page }) => {
  const composer = newThreadComposer(page)
  await expect(composer).toBeEditable()
  await selectModelForNewThread(page, 'commandcode_work/gpt-6-luna')
  await composer.fill('message sent during workspace preparation')
  await expect(composer).toHaveText('message sent during workspace preparation')
  await composer.press('Enter')
})

Then('the message is delivered from its new thread workspace', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-submit-provisions-the-thread-workspace', async () => {
    await expect(newThreadComposer(page)).toHaveCount(0, { timeout: 45_000 })
    await expect(page.getByText('message sent during workspace preparation', { exact: true })).toBeVisible()
    await expect(page.getByRole('status', { name: /^thread-/ })).toHaveCount(0)
    const threadName = await currentHeaderThreadName(page)
    expect(threadName).toMatch(/^thread-/)
    await expect.poll(() => workspaceNames(repository, [threadName])).toEqual(['default', threadName].sort())
  })
  await finishJourneyAssertions(page)
})

When('the New thread destination lookup is held', async ({ page }: { page: Page }) => {
  let requestSeen = false
  let releaseLookup: (() => void) | undefined
  const lookupGate = new Promise<void>(resolve => {
    releaseLookup = resolve
  })
  heldDestinationLookups.set(page, {
    wasRequested: () => requestSeen,
    release: () => releaseLookup?.(),
  })
  await page.context().route('**/api/**', async route => {
    const parsedRequest = Schema.decodeUnknownOption(destinationRequestSchema)(route.request().postDataJSON())
    if ((Option.isNone(parsedRequest) && batchedDestinationIds(route.request()).length === 0) || requestSeen) return route.continue()
    requestSeen = true
    await lookupGate
    return route.continue()
  })
})

When('Backlog is selected while the destination lookup is held', async ({ page }: { page: Page }) => {
  await expect.poll(heldDestinationLookupFor(page).wasRequested).toBe(true)
  // The rail keeps Backlog under Work; openGlobalPanel picks it wherever the layout seats it.
  await openGlobalPanel(page, 'Backlog')
  await expect(page.getByRole('tab', { name: 'Backlog', exact: true })).toHaveAttribute('aria-selected', 'true')
})

When('the held New thread destination lookup is released', async ({ page }: { page: Page }) => {
  heldDestinationLookupFor(page).release()
})

Then('the completed first send leaves Backlog selected', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-new-thread-first-send-keeps-backlog-selected', async () => {
    await expect(page.getByText(/^Thread started in /u)).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Backlog', exact: true })).toHaveAttribute('aria-selected', 'true')
  })
  await finishJourneyAssertions(page)
})

When('the next five New thread destination lookups fail', async ({ page }: { page: Page }) => {
  let remainingFailures = 5
  await page.context().route('**/api/**', async route => {
    const failure = { ok: false, error: { code: 'e2e.destination-failed', message: 'Injected destination failure', details: {} } }
    const batched = remainingFailures === 0 ? [] : batchedDestinationIds(route.request())
    if (batched.length > 0) {
      remainingFailures = Math.max(0, remainingFailures - batched.length)
      return route.fulfill({
        status: 200,
        contentType: 'application/x-ndjson',
        body: batched.map(id => `${JSON.stringify({ id, result: failure })}\n`).join(''),
      })
    }
    const parsedRequest = Schema.decodeUnknownOption(destinationRequestSchema)(route.request().postDataJSON())
    if (Option.isNone(parsedRequest) || remainingFailures === 0) return route.continue()
    remainingFailures -= 1
    const request = parsedRequest.value
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        type: 'server-response',
        rpcId: request.rpcId,
        result: failure,
      }),
    })
  })
})

Then('a failed destination lookup leaves the first send retryable', async ({ page }: { page: Page }) => {
  const destination = page.getByLabel('New thread destination', { exact: true })
  const composer = newThreadComposer(page)
  await expect(destination.getByRole('alert')).toContainText("Could not read the project's workspaces.")
  await composer.fill('first message from the inherited workspace')
  await composer.press('Enter')
  await expect(composer).toHaveText('first message from the inherited workspace')
  await expect(page.getByText('The workspace could not be prepared; the message was not sent. Send again to retry.', { exact: true })).toBeVisible()
  const previousThread = provisionedThreadName(page)
  await expectDraftThreadWorkspace(page, previousThread)
  expect(workspaceNames(repositoryFor(page), [previousThread])).toEqual(['default', previousThread].sort())
  await destination.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(destination.getByRole('alert')).toHaveCount(0)
  await expect(composer).toHaveText('first message from the inherited workspace')
  await expect.poll(() => workspaceNames(repositoryFor(page), [previousThread])).toHaveLength(3)
  await finishJourneyAssertions(page)
})

Then('the blank new thread keeps the previous workspace until it sends', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  const previousThread = provisionedThreadName(page)
  await recordAssertion(page, 'jj-integration-empty-new-thread-defers-its-workspace', async () => {
    await expect(newThreadComposer(page)).toBeVisible()
    await expect(newThreadComposer(page)).toHaveText('')
    await expectDraftThreadWorkspace(page, previousThread)
    await expectOwnWorkspace(page, true)
    await expect(page.getByRole('status', { name: 'Preparing own workspace…', exact: true })).toHaveCount(0)
    expect(workspaceNames(repository, [previousThread])).toEqual(['default', previousThread])
  })
  await finishJourneyAssertions(page)
})

When('the blank new thread sends its first message', async ({ page }: { page: Page }) => {
  const sourceSessionId = new URL(page.url()).searchParams.get('thread')
  if (sourceSessionId === null) throw new Error('The blank New thread has no Session ID in the URL.')
  const composer = newThreadComposer(page)
  await composer.fill('first message from the inherited workspace')
  await composer.press('Enter')
  await expect(newThreadComposer(page)).toHaveCount(0, { timeout: 45_000 })
  const destinationSessionId = (): string | null => new URL(page.url()).searchParams.get('thread')
  await expect.poll(destinationSessionId, { timeout: 15_000 }).not.toBe(sourceSessionId)
  const destination = destinationSessionId()
  if (destination === null) throw new Error('The submitted thread has no Session ID in the URL.')
  firstSendMainTabTransitions.set(page, { sourceSessionId, destinationSessionId: destination })
})

Then('the submitted thread replaces the blank main tab', async ({ page }: { page: Page }) => {
  const transition = firstSendMainTabTransitions.get(page)
  if (transition === undefined) throw new Error('No first-send main-tab transition was recorded.')
  const tabs = page.getByRole('tablist', { name: 'Open views', exact: true })
  await recordAssertion(page, 'jj-integration-first-send-replaces-blank-main-tab', async () => {
    expect(transition.destinationSessionId).not.toBe(transition.sourceSessionId)
    await expect(tabs.locator(`[data-tab-id="thread:${transition.sourceSessionId}"]`)).toHaveCount(0)
    await expect(tabs.locator(`[data-tab-id="thread:${transition.destinationSessionId}"]`)).toHaveAttribute('aria-selected', 'true')
  })
})

Then('the new thread provisioned its own jj workspace instead of the previous one', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  const previousThread = provisionedThreadName(page)
  await expect(page.getByText('first message from the inherited workspace', { exact: true })).toBeVisible({ timeout: 45_000 })
  const threadName = await currentHeaderThreadName(page)
  await recordAssertion(page, 'jj-integration-new-thread-provisions-its-own-workspace', async () => {
    expect(threadName).not.toBe(previousThread)
    await expect.poll(() => workspaceNames(repository, [previousThread, threadName])).toEqual(['default', previousThread, threadName].sort())
    expect(commitIdOf(repository, `${threadName}@-`)).toBe(repository.baseCommitId)
  })
  provisionedThreads.set(page, threadName)
  await finishJourneyAssertions(page)
})

When('the thread workspace gains a revision described {string}', async ({ page }: { page: Page }, description: string) => {
  const repository = repositoryFor(page)
  const threadPath = join(repository.threadsPath, provisionedThreadName(page))
  await writeFile(join(threadPath, 'feature.txt'), `${description}\n`)
  jjAt(threadPath, repository.temporaryRoot, ['describe', '--message', description])
})

Then('the blank new thread returns to the owning project checkout', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-new-thread-returns-to-project', async () => {
    await expect(newThreadComposer(page)).toBeVisible()
    await expect(newThreadComposer(page)).toHaveText('')
    await expect(projectButton(page)).toHaveText('repo', { timeout: 15_000 })
    await openComposerLocation(page)
    await expect(workspaceToggle(page)).toBeVisible()
    await expectOwnWorkspace(page, false)
    expect(workspaceNames(repository, [provisionedThreadName(page)])).toEqual(['default', provisionedThreadName(page)])
  })
  await finishJourneyAssertions(page)
})

When('a disposable jj repository with an asset icon is chosen as the New thread project', async ({ page }: { page: Page }) => {
  const repository = await createRepository(page)
  await mkdir(join(repository.repositoryPath, 'assets'), { recursive: true })
  await writeFile(
    join(repository.repositoryPath, 'assets', 'icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#3b82f6"/></svg>',
  )
  await chooseProjectPath(page, repository.repositoryPath)
  await expect(projectButton(page)).toHaveText('repo')
})

Then('the project row shows the icon the repository ships', async ({ page }: { page: Page }) => {
  // Project rows only exist while the thread list groups by project.
  await ThreadListFilter.selectGroup(page, page.getByRole('region', { name: 'Threads', exact: true }), 'Project')
  await recordAssertion(page, 'jj-integration-project-icon-comes-from-the-repository', async () => {
    await expect(page.locator('[data-project-icon-source="assets/icon.svg"]')).toBeVisible({ timeout: 30_000 })
  })
  await finishJourneyAssertions(page)
})

When('a plain folder is chosen as the New thread project', async ({ page }: { page: Page }) => {
  const root = await createScratchDirectory('dshx-jj-not-a-repository-')
  const folder = join(root, 'plain-project')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'README.md'), 'plain folder\n')
  plainFolders.set(page, folder)
  await chooseProjectPath(page, folder)
  await expect(projectButton(page)).toHaveText('plain-project')
})

Then('the destination bar offers Initialize repository instead of a workspace toggle', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-not-a-repository-offers-initialize', async () => {
    await openComposerLocation(page)
    const destination = page.getByLabel('New thread destination', { exact: true })
    await expect(destination.getByText('Not a Jujutsu repository', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(destination.getByRole('button', { name: 'Initialize repository', exact: true })).toBeVisible()
  })
})

When('Initialize repository is clicked in the destination bar', async ({ page }: { page: Page }) => {
  await openComposerLocation(page)
  await page.getByLabel('New thread destination', { exact: true }).getByRole('button', { name: 'Initialize repository', exact: true }).click()
})

Then('the opened project becomes a Jujutsu repository', async ({ page }: { page: Page }) => {
  const folder = plainFolders.get(page)
  if (folder === undefined) throw new Error('The plain-folder fixture was not created for this scenario.')
  await recordAssertion(page, 'jj-integration-enable-jujutsu-initializes-in-place', async () => {
    await expect.poll(() => existsSync(join(folder, '.jj')), { timeout: 60_000 }).toBe(true)
    const destination = page.getByLabel('New thread destination', { exact: true })
    await expect(destination.getByText('Not a Jujutsu repository', { exact: true })).toHaveCount(0, { timeout: 30_000 })
    await openComposerLocation(page)
    await expect(workspaceToggle(page)).toBeVisible()
  })
  await finishJourneyAssertions(page)
})

Then('the destination bar offers the main bookmark in the shared checkout', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-destination-names-the-local-host', async () => {
    await openComposerLocation(page)
    await expect(page.getByLabel('New thread destination', { exact: true }).getByText('Local', { exact: true })).toBeVisible()
  })
  await recordAssertion(page, 'jj-integration-destination-starts-on-the-configured-bookmark', async () => {
    await openComposerLocation(page)
    await workspaceToggle(page).click()
    await expect(page.getByRole('option', { name: 'main', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
  })
  await recordAssertion(page, 'jj-integration-destination-defaults-to-the-shared-checkout', async () => {
    await expectOwnWorkspace(page, false)
    expect(workspaceNames(repository)).toEqual(['default'])
  })
})

Then('the New thread runs in its own jj workspace on {string}', async ({ page }: { page: Page }, bookmark: string) => {
  const repository = repositoryFor(page)
  const threadName = await currentThreadName(page)
  const expectedWorkspaceNames = [...new Set(['default', provisionedThreadName(page), threadName])].sort()
  const expectedParent = bookmark === 'release' ? repository.releaseCommitId : repository.baseCommitId
  await recordAssertion(page, `jj-integration-isolated-thread-starts-on-${bookmark}`, async () => {
    await expectOwnWorkspace(page, true, bookmark)
    await expect.poll(() => workspaceNames(repository, expectedWorkspaceNames)).toEqual(expectedWorkspaceNames)
    expect(commitIdOf(repository, `${threadName}@-`)).toBe(expectedParent)
  })
})

Then('the blank thread returns to the shared checkout and its workspace is kept as a spare', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  const threadName = provisionedThreadName(page)
  await recordAssertion(page, 'jj-integration-spare-kept-on-toggle', async () => {
    await expectOwnWorkspace(page, false)
    await expect.poll(() => workspaceNames(repository, [threadName])).toEqual(['default', threadName])
  })
})

Then('the destination bar offers neither a bookmark nor a workspace toggle', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-no-folder-has-no-jj-destination', async () => {
    await expect(projectButton(page)).toHaveText(/no-folder|No folder/)
    await openComposerLocation(page)
    await expect(page.getByLabel('New thread destination', { exact: true }).getByText('Local', { exact: true })).toBeVisible()
    await expect(workspaceToggle(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'main', exact: true })).toHaveCount(0)
  })
  await finishJourneyAssertions(page)
})

When('the rebase command is submitted in the thread composer', async ({ page }: { page: Page }) => {
  const composer = threadComposer(page)
  await expect(composer).toBeVisible()
  await composer.fill('/rebase')
  await composer.press('Enter')
})

Then('the thread header has no Rebase button', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-shared-checkout-has-no-rebase-button', () => expect(rebaseButton(page)).toHaveCount(0))
})

Then('the rebase command advances main and reports success', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-rebase-command-advances-main', async () => {
    await expect(page.getByText(/Landed 1 revision on main/)).toBeVisible()
    await expect.poll(() => descriptionOf(repository, 'main')).toBe('Rebase from command')
    expect(commitIdOf(repository, 'main-')).toBe(repository.baseCommitId)
  })
  await finishJourneyAssertions(page)
})

Then('the rebase command refuses the shared checkout without moving main', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-rebase-command-refuses-shared-checkout', async () => {
    await expect(
      page.getByText('This thread works in the project checkout, so there is nothing to land. Start a thread in its own workspace to use /rebase.', {
        exact: true,
      }),
    ).toBeVisible()
    expect(commitIdOf(repository, 'main')).toBe(repository.baseCommitId)
  })
  await finishJourneyAssertions(page)
})

Then('Rebase is disabled before there are revisions to rebase', async ({ page }: { page: Page }) => {
  await openWorkspaceMenu(page)
  await recordAssertion(page, 'jj-integration-rebase-is-disabled-without-work', async () => {
    await expect(workspaceMenu(page)).toContainText('Nothing to land')
    await expect(rebaseButton(page)).toBeDisabled()
  })
})

Then('Rebase refuses the placeholder description and leaves main in place', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await openWorkspaceMenu(page)
  await expect(workspaceMenu(page)).toContainText('1 to land', { timeout: 10_000 })
  await expect(rebaseButton(page)).toBeEnabled()
  await rebaseButton(page).click()
  await confirmLand(page)
  await recordAssertion(page, 'jj-integration-rebase-asks-for-a-description', async () => {
    await expect(page.getByRole('alert').filter({ hasText: /^1 revision has no description\. Describe it, then land again\./ })).toBeVisible()
    expect(commitIdOf(repository, 'main')).toBe(repository.baseCommitId)
  })
})

Then('Rebase moves main onto the work described {string}', async ({ page }: { page: Page }, description: string) => {
  const repository = repositoryFor(page)
  await openWorkspaceMenu(page)
  await expect(workspaceMenu(page)).toContainText('1 to land')
  await rebaseButton(page).click()
  await recordAssertion(page, 'jj-integration-land-asks-before-it-moves-main', async () => {
    await expect(page.getByRole('alertdialog', { name: 'Land 1 revision on main?', exact: true })).toContainText(description)
    expect(commitIdOf(repository, 'main')).toBe(repository.baseCommitId)
  })
  await confirmLand(page)
  await recordAssertion(page, 'jj-integration-rebase-moves-the-bookmark', async () => {
    // Round three item 27: the header's "✓ Landed" confirms; no toast covers the header, and focus is not dropped.
    await expectLandConfirmedInHeader(page)
    await expect(page.getByRole('alert').filter({ hasText: /Landed \d+ revisions? on main/u })).toHaveCount(0)
    await openWorkspaceMenu(page)
    await expect(rebaseButton(page)).toBeDisabled()
    const notice = page.getByTestId('jj-thread-rebased-notice')
    await expect(notice).toHaveCount(1)
    expect(descriptionOf(repository, 'main')).toBe(description)

    await expect(notice).toBeVisible()
    // One line: where and when; the short revision id is in the tooltip of its words.
    await expect(notice.getByTestId('jj-integration-marker-text')).toHaveText('Landed on main')
    await expect(notice).toContainText('just now')
    await expect(notice).not.toContainText(changeIdOf(repository, 'main'))
    await notice.getByTestId('jj-integration-marker-text').focus()
    await expect(page.getByRole('tooltip')).toContainText(changeIdOf(repository, 'main').slice(0, 8))
    await expect(notice.getByRole('button', { name: 'Mark this landed thread done', exact: true })).toBeEnabled()
    await expect(notice.getByRole('button', { name: 'Archive this landed thread', exact: true })).toHaveCount(0)
    // A thread lands more than once, so each land is a row in the transcript rather than a banner in the composer dock.
    const noticeBounds = await notice.boundingBox()
    const composerBounds = await threadComposer(page).boundingBox()
    if (noticeBounds === null || composerBounds === null) throw new Error('The rebased notice or the composer has no layout box.')
    expect(noticeBounds.y + noticeBounds.height).toBeLessThan(composerBounds.y)
    expect(commitIdOf(repository, 'main-')).toBe(repository.baseCommitId)
  })
  await finishJourneyAssertions(page)
})

Then('Rebase detects the follow-up revision without reloading', async ({ page }: { page: Page }) => {
  await openWorkspaceMenu(page)
  await recordAssertion(page, 'jj-integration-rebase-refreshes-new-work-without-reload', async () => {
    await expect(workspaceMenu(page)).toContainText('1 to land', { timeout: 10_000 })
    await expect(rebaseButton(page)).toBeEnabled()
  })
})

When('the end of the turn offers no integration before there is work', async ({ page }: { page: Page }) => {
  await expect(turnEndIntegrateOffer(page)).toHaveCount(0)
})

Then('the end of the turn offers one revision to integrate into main', async ({ page }: { page: Page }) => {
  const offer = turnEndIntegrateOffer(page)
  await recordAssertion(page, 'jj-integration-turn-end-integrates-in-one-click', async () => {
    await expect(offer).toBeVisible({ timeout: 20_000 })
    await expect(offer).toContainText('1 revision ready to land on main.')
    // Round three item 27: the header shows Land, so the offer keeps its sentence and drops its own button.
    await expect(page.getByRole('button', { name: 'Land this thread', exact: true })).toBeVisible()
    await expect(offer.getByRole('button', { name: 'Land on main', exact: true })).toHaveCount(0)
    // The offer names the exact revisions the button moves, so landing is never blind.
    await offer.getByRole('button', { name: 'Show the revisions that will land' }).click()
    await expect(offer.getByRole('list', { name: 'Revisions landing on main' })).toContainText('One click work')
    await expect(offer.getByRole('button', { name: 'Hide the revisions that will land' })).toHaveAttribute('aria-expanded', 'true')
  })
  // One click away means inside the reading flow: above the composer, not hidden in the header.
  const offerBounds = await offer.boundingBox()
  const composerBounds = await threadComposer(page).boundingBox()
  if (offerBounds === null || composerBounds === null) throw new Error('The turn-end offer or the thread composer has no layout box.')
  expect(offerBounds.y + offerBounds.height).toBeLessThanOrEqual(composerBounds.y)
  await finishJourneyAssertions(page)
})

When('the integration is clicked at the end of the turn', async ({ page }: { page: Page }) => {
  // The offer under the answer drops its button while the header shows Land (round three item 27): the one Land on
  // screen is the header's, and every Land asks the same question (round two item 18).
  await page.getByRole('button', { name: 'Land this thread', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Land on main', exact: true }).click()
})

Then('the inline integration advances main and confirms it in the chat', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-turn-end-land-confirms-in-chat', async () => {
    const notice = page.getByTestId('jj-thread-rebased-notice')
    await expect(notice).toHaveCount(1)
    await expect(notice).toContainText('Landed on main')
    await expect(turnEndIntegrateOffer(page)).toHaveCount(0)
    await expectLandConfirmedInHeader(page)
    expect(descriptionOf(repository, 'main')).toBe('One click work')
    expect(commitIdOf(repository, 'main-')).toBe(repository.baseCommitId)
  })
  await finishJourneyAssertions(page)
})

When("the thread's work is rebased outside the UI", async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  const threadPath = join(repository.threadsPath, provisionedThreadName(page))
  jjAt(threadPath, repository.temporaryRoot, ['rebase', '-b', '@', '-d', 'main'])
  jjAt(threadPath, repository.temporaryRoot, ['bookmark', 'set', 'main', '-r', '@'])
  jjAt(threadPath, repository.temporaryRoot, ['new', 'main'])
})

Then('Rebase reflects the external rebase without reloading', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await openWorkspaceMenu(page)
  await recordAssertion(page, 'jj-integration-rebase-refreshes-external-rebase-without-reload', async () => {
    await expect(workspaceMenu(page)).toContainText('Nothing to land', { timeout: 10_000 })
    await expect(rebaseButton(page)).toBeDisabled()
    expect(descriptionOf(repository, 'main')).toBe('Follow-up after a steer')
  })
})

When('the thread is settled from the rebase notice', async ({ page }: { page: Page }) => {
  const notice = page.getByTestId('jj-thread-rebased-notice').last()
  await notice.getByRole('button', { name: 'Mark this landed thread done', exact: true }).click()
  // Settled status belongs to the sidebar; this notice remains available instead of tracking the local click.
  await expect(notice.getByRole('button', { name: 'Mark this landed thread done', exact: true })).toBeEnabled()
})

Then('the thread appears in the Settled sidebar section', async ({ page }: { page: Page }) => {
  await ThreadListFilter.selectView(page, await threadList(page), 'All threads')
  await ThreadSidebarJourney.arrangeManually(page)
  const settledSection = (await threadList(page)).getByRole('button', { name: 'Done (1)', exact: true })
  await recordAssertion(page, 'jj-integration-rebased-thread-can-be-settled-from-notice', () => expect(settledSection).toBeVisible())
  await finishJourneyAssertions(page)
})

When('the Thread workspaces panel is opened', async ({ page }: { page: Page }) => {
  await openGlobalPanel(page, 'Land')
  await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
})

Then('the Thread integration panel prioritises work needing attention', async ({ page }: { page: Page }) => {
  await expect(page.getByRole('button', { name: /^Needs you/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Ready/ })).toBeVisible()
  await expect(threadRow(page).getByRole('button', { name: 'Land', exact: true })).toBeVisible()
})

When('the All integration view is selected', async ({ page }: { page: Page }) => {
  await page.getByRole('button', { name: /^All/ }).click()
})

Then('the Thread integration panel keeps its counts visible', async ({ page }: { page: Page }) => {
  const filters = page.getByRole('navigation', { name: 'Filter thread workspaces', exact: true })
  await expect(filters.getByRole('button', { name: /^Needs you\s*\d+$/ })).toBeVisible()
  await expect(filters.getByRole('button', { name: /^Ready to land\s*\d+$/ })).toBeVisible()
  await expect(filters.getByRole('button', { name: /^All\s*\d+$/ })).toHaveAttribute('aria-pressed', 'true')
  // A filter that counts nothing takes no seat.
  await expect(filters.getByRole('button', { name: /^Conflicts/ })).toHaveCount(0)
  await expect(filters.getByRole('button', { name: /^Blocked/ })).toHaveCount(0)
})

Then('the thread row details show revisions, sessions, path and preview', async ({ page }: { page: Page }) => {
  const row = threadRow(page)
  await row.getByRole('button', { name: 'View details', exact: true }).click()
  await expect(row.getByText('Detailed work', { exact: false })).toBeVisible()
  // Details name the workspace; its absolute path stays in the tooltip.
  await expect(row.locator('dd').getByText(provisionedThreadName(page), { exact: true })).toBeVisible()
  await expect(row.getByText(threadWorkspacePathFor(page), { exact: true })).toHaveCount(0)
  await expect(row.getByRole('button', { name: `Copy workspace ID ${provisionedThreadName(page)}`, exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Open thread: jj integration rebase e2e thread', exact: true }).first()).toBeVisible()
  await row.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(row).toContainText('jj integration rebase e2e thread')
})

Then('the New thread picker lists Projects but not the thread workspaces of a disposable repository', async ({ page }: { page: Page }) => {
  await page
    .getByRole('button', { name: /^(?:New session|New thread)$/ })
    .first()
    .click()
  await expect(newThreadComposer(page)).toBeVisible()
  const repository = await createRepository(page)
  await chooseProjectPath(page, repository.repositoryPath)
  await chooseWorkspace(page, 'Own workspace')
  await expectDraftThreadWorkspace(page, /^thread-/)
  provisionedThreads.set(page, await currentThreadName(page))
  await selectModelForNewThread(page, 'commandcode_work/gpt-6-luna')
  const settled = page.getByRole('status').filter({ hasText: /^(Reply ready|Turn failed|Worked|Completed|Failed|Stopped|Cancelled)$/ })
  const settledCount = await settled.count()
  await newThreadComposer(page).fill('jj picker workspace seed')
  await newThreadComposer(page).press('Enter')
  await expect(settled).toHaveCount(settledCount + 1, { timeout: 60_000 })
  await expect(page.getByRole('textbox', { name: threadComposerName, exact: true })).toBeVisible()
  await expect.poll(() => workspaceNames(repository)).toContain(provisionedThreadName(page))
  await page.reload()
  await expect(threadComposer(page)).toBeVisible()
  await page
    .getByRole('button', { name: /^(?:New session|New thread)$/ })
    .first()
    .click()
  await expect(newThreadComposer(page)).toBeVisible()
  await selectModelForNewThread(page, 'commandcode_work/gpt-6-luna')
  await projectButton(page).click()

  const picker = page.getByRole('dialog', { name: 'Choose a project', exact: true })
  const projects = picker.getByRole('listbox', { name: 'Projects', exact: true })
  await expect(projects.getByRole('option', { name: /^No folder/ }).first()).toBeVisible()
  // A project picker lists projects, never thread workspaces: the run row's Workspace segment owns those.
  await expect(picker.getByRole('group', { name: 'JJ workspaces', exact: true })).toHaveCount(0)
  await expect(picker.getByText(provisionedThreadName(page), { exact: false })).toHaveCount(0)
})

/** Long enough to queue, undo and queue again while the turn still runs, even on a loaded machine. */
const BUSY_BASH_DIRECTIVE = `[[once call bash ${JSON.stringify({ command: 'sleep 60 && echo queued-integration', description: 'Keep the thread busy' })}]]`
const queueIntegrationButton = (page: Page) => page.getByRole('button', { name: 'Queue landing on main', exact: true })
const undoQueuedIntegrationButton = (page: Page) => workspaceMenu(page).getByRole('button', { name: 'Cancel the queued landing on main', exact: true })

When('the New thread screen is reopened', async ({ page }: { page: Page }) => {
  await page.keyboard.press('Escape')
  await page
    .getByRole('button', { name: /^(?:New session|New thread)$/ })
    .first()
    .click()
  await expect(newThreadComposer(page)).toBeVisible()
})

When('the fake model keeps the thread workspace busy with a long bash call', async ({ page }: { page: Page }) => {
  await selectModelForNewThread(page, 'commandcode_work/gpt-6-luna')
  await newThreadComposer(page).fill(BUSY_BASH_DIRECTIVE)
  await newThreadComposer(page).press('Enter')
  await expect(
    page
      .getByRole('timer', { name: /^Running for \d+s/ })
      .or(page.getByText('Keep the thread busy'))
      .first(),
  ).toBeVisible({ timeout: 30_000 })
})

Then('the workspace menu offers to queue the integration while the thread works', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await openWorkspaceMenu(page)
  await recordAssertion(page, 'jj-integration-queue-offered-while-busy', async () => {
    // The thread status reads jj while the turn's bash call also runs, so it answers slower than an idle thread's.
    await expect(workspaceMenu(page)).toContainText('1 to land', { timeout: 45_000 })
    await expect(queueIntegrationButton(page)).toBeEnabled()
    await expect(rebaseButton(page)).toHaveCount(0)
    expect(commitIdOf(repository, 'main')).toBe(repository.baseCommitId)
  })
})

When('the integration is queued from the workspace menu', async ({ page }: { page: Page }) => {
  await openWorkspaceMenu(page)
  await queueIntegrationButton(page).click()
})

Then('the thread shows the queued integration notice with Undo', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await ThreadListFilter.selectView(page, await threadList(page), 'All threads')
  await recordAssertion(page, 'jj-integration-queued-integration-shows-undo', async () => {
    const notice = page.getByTestId('jj-thread-integration-queued-notice')
    await expect(notice).toContainText('Landing on main queued')
    await expect(notice.getByRole('button', { name: 'Cancel the queued landing on main' })).toBeEnabled()
    await expect(page.getByTestId('thread-sidebar-integration-queued-tag')).toBeVisible()
    expect(commitIdOf(repository, 'main')).toBe(repository.baseCommitId)
  })
})

When('the queued integration is undone', async ({ page }: { page: Page }) => {
  await page.keyboard.press('Escape')
  await page.getByTestId('jj-thread-integration-queued-notice').getByRole('button', { name: 'Cancel the queued landing on main' }).click()
  await expect(page.getByTestId('jj-thread-integration-unqueued-notice')).toContainText('Queued landing on main cancelled.')
  await expect(page.getByTestId('thread-sidebar-integration-queued-tag')).toHaveCount(0, { timeout: 15_000 })
})

Then('the undone integration leaves main in place and can be queued again', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await openWorkspaceMenu(page)
  await recordAssertion(page, 'jj-integration-undone-integration-can-be-queued-again', async () => {
    await expect(queueIntegrationButton(page)).toBeEnabled({ timeout: 10_000 })
    await expect(workspaceMenu(page)).not.toContainText('Queued:')
    expect(commitIdOf(repository, 'main')).toBe(repository.baseCommitId)
  })
})

Then('main advances onto the work described {string} once the thread is idle', async ({ page }: { page: Page }, description: string) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-queued-integration-lands-when-idle', async () => {
    await expect.poll(() => descriptionOf(repository, 'main'), { timeout: 150_000, intervals: [1_000] }).toBe(description)
    expect(commitIdOf(repository, 'main-')).toBe(repository.baseCommitId)
    await openWorkspaceMenu(page)
    await expect(workspaceMenu(page)).not.toContainText('Queued:', { timeout: 15_000 })
    await expect(page.getByTestId('thread-sidebar-integration-queued-tag')).toHaveCount(0, { timeout: 15_000 })
    await expect(page.getByTestId('thread-sidebar-rebased-tag')).toBeVisible()
    await expect(page.getByTestId('jj-thread-rebased-notice')).toBeVisible()
  })
  await finishJourneyAssertions(page)
})

Then('the thread row offers Integrate for its 1 revision', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-panel-offers-integrate-only-for-valid-work', async () => {
    await expect(threadRow(page).getByText('1 pending revision', { exact: true })).toBeVisible()
    await expect(threadRow(page).getByRole('button', { name: 'Land', exact: true })).toBeVisible()
    await expect(threadRow(page).getByRole('button', { name: 'Discard', exact: true })).toHaveCount(0)
  })
})

When('a ready workspace is selected for batch integration', async ({ page }: { page: Page }) => {
  await threadRow(page)
    // The batch checkbox names the thread, not its workspace folder (b:212a).
    .getByRole('checkbox', { name: `Select “${REBASE_THREAD_TITLE}” to land in a batch`, exact: true })
    .check()
})

Then('Integrate selected is enabled', async ({ page }: { page: Page }) => {
  await expect(page.getByRole('button', { name: 'Land selected (1)', exact: true })).toBeEnabled()
})

When('Integrate selected is clicked', async ({ page }: { page: Page }) => {
  await page.getByRole('button', { name: 'Land selected (1)', exact: true }).click()
})

Then('the thread workspace row immediately shows that it is integrated', async ({ page }: { page: Page }) => {
  const row = threadRow(page)
  await expect(row.getByText('Landed', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Land', exact: true })).toHaveCount(0)
})

When('the conversation is opened from its workspace row', async ({ page }: { page: Page }) => {
  await threadRow(page)
    .getByRole('button', { name: /^Open thread:/ })
    .first()
    .click()
  await expect(page.getByRole('navigation', { name: /^(?:Thread|Session) hierarchy$/ })).toContainText('jj integration rebase e2e thread')
})

When('the Thread workspaces side panel is opened', async ({ page }: { page: Page }) => {
  await openWorkspaceMenu(page)
  await page.getByRole('button', { name: 'Open thread workspaces in side panel', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Workspaces', exact: true }).last()).toBeVisible()
})

Then('the thread header offers Rebase for its 1 revision', async ({ page }: { page: Page }) => {
  await openWorkspaceMenu(page)
  await recordAssertion(page, 'jj-integration-header-offers-rebase-with-work', async () => {
    await expect(workspaceMenu(page)).toContainText('1 to land', { timeout: 10_000 })
    await expect(rebaseButton(page)).toBeEnabled()
  })
})

Then('the thread header shows nothing to rebase without reloading', async ({ page }: { page: Page }) => {
  await openWorkspaceMenu(page)
  await recordAssertion(page, 'jj-integration-header-refreshes-external-rebase', async () => {
    await expect(workspaceMenu(page)).toContainText('Nothing to land', { timeout: 10_000 })
    await expect(rebaseButton(page)).toBeDisabled()
  })
})

Then('the thread header has no native session-log menu', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-header-owns-the-session-log-menu', () =>
    expect(page.getByRole('button', { name: 'More actions', exact: true })).toHaveCount(0),
  )
})

Then('the session log downloads from the thread workspace menu', async ({ page }: { page: Page }) => {
  await openWorkspaceMenu(page)
  await recordAssertion(page, 'jj-integration-menu-downloads-the-session-log', async () => {
    const row = page.getByRole('button', { name: 'Download thread log', exact: true })
    const responsePromise = page.waitForResponse(response => new URL(response.url()).pathname === '/api/session.export', { timeout: 15_000 })
    const downloadPromise = page.waitForEvent('download', { timeout: 15_000 })
    await row.click()
    const [response, download] = await Promise.all([responsePromise, downloadPromise])
    expect(response.status()).toBe(200)
    expect(download.suggestedFilename()).toMatch(/\.zip$/u)
  })
})

Then('its Preview shows the latest message', async ({ page }: { page: Page }) => {
  const row = threadRow(page)
  await row.getByRole('button', { name: 'View details', exact: true }).click()
  await row.getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(row).toContainText('jj integration rebase e2e thread')
})

When("{string} is chosen from the thread row's More menu", async ({ page }: { page: Page }, item: string) => {
  await threadRow(page)
    .getByRole('button', { name: `More actions for ${REBASE_THREAD_TITLE}`, exact: true })
    .click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
})

Then('the confirmation names the thread and its 1 revision to rebase', async ({ page }: { page: Page }) => {
  await recordAssertion(page, 'jj-integration-removal-confirmation', async () => {
    const dialog = page.getByRole('alertdialog')
    await expect(dialog.getByRole('heading')).toHaveText(`Remove the workspace of “${REBASE_THREAD_TITLE}” and abandon 1 unlanded revision?`)
    await expect(dialog).toContainText('deletes its folder')
    await expect(dialog).toContainText('threads stay in DSH and are not archived')
  })
})

When('the removal is confirmed', async ({ page }: { page: Page }) => {
  await page.getByRole('alertdialog').getByRole('button', { name: 'Abandon work and remove workspace', exact: true }).click()
})

Then('the thread workspace is gone from jj and from the panel', async ({ page }: { page: Page }) => {
  const repository = repositoryFor(page)
  await recordAssertion(page, 'jj-integration-remove-preserves-session', async () => {
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect.poll(() => workspaceNames(repository)).toEqual(['default'])
    await expect(threadRow(page)).toHaveCount(0)
    await expect(page.getByText(repository.repositoryPath, { exact: true })).toHaveCount(0)
    await expect(page.getByRole('navigation', { name: /^(?:Thread|Session) hierarchy$/ })).toContainText('jj integration rebase e2e thread')
  })
  await finishJourneyAssertions(page)
})

After(async ({ page }: { page: Page }) => {
  heldDestinationLookups.get(page)?.release()
  heldDestinationLookups.delete(page)
  const repository = repositories.get(page)
  if (repository === undefined) return
  repositories.delete(page)
  // The Host prewarms the next thread's spare workspace in the background, so the store can still be written while
  // the fixture is removed; retry instead of failing the journey on the teardown.
  await rm(repository.temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
