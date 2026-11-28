import { spawnSync } from 'node:child_process'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { randomBytes } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeJson, jsonValueSchema } from '../json.js'
import type { JsonValue } from '../json.js'
import type { Page } from 'playwright'
import type { DialogsService, ToastsService } from '../client/app-services.js'
import type { ReachSeed } from '../project/features.js'
import { DSHFILES_ROOT } from '../project/local-bundles.js'
import { FAKE_COMMAND_CODE_MODEL, FAKE_COMMAND_CODE_MODEL_ID } from './fake-command-code.js'
import { spawnGuardedDetached } from './guarded-spawn.js'
import { ScratchRegistry } from './registry.js'
import { ScratchError, ScratchStateRuntime, type ScratchState } from './state.js'

const NEW_THREAD_COMPOSER = /^Describe what you want to build, \/ commands, @ files or (?:threads|sessions)$/u
const THREAD_COMPOSER = /^Message or run a task, \/ commands, @ files or (?:threads|sessions)$/u

/** Both a local blank draft and a Host-backed blank Session can be the New thread surface. */
const fakeProviderComposer = (page: Page) =>
  page
    .getByRole('textbox', { name: NEW_THREAD_COMPOSER, exact: true })
    .or(page.getByRole('textbox', { name: THREAD_COMPOSER, exact: true }))
    .filter({ visible: true })
const AI_ACCOUNTS_BUTTON_NAME = 'AI Accounts: Accounts'
const AI_ACCOUNTS_SETTINGS_NAME = 'AI Accounts'
const FAKE_PROVIDER_ROUTE_SLUG = 'dshx_fake_commandcode'
export const NEW_THREAD_START_BUTTON_NAME = /^(?:New thread|New session)$/i
/** The thread header's title landmark (rich-composer `session.hierarchy`), which names the sent thread. */
export const THREAD_HIERARCHY_NAVIGATION_NAME = 'Thread hierarchy'
const fakeProviderScript = fileURLToPath(new URL('./fake-provider-main.js', import.meta.url))

const openSettingsDialog = async (page: Page, timeoutMs: number): Promise<void> => {
  const launcher = page.locator('[data-slot="settings.launcher"] button').first()
  if (await launcher.isVisible()) await launcher.click({ timeout: timeoutMs })
  else await page.getByRole('button', { name: 'Account menu', exact: true }).click({ timeout: timeoutMs })
  await page.getByRole('menuitem', { name: /^Settings/ }).click({ timeout: timeoutMs })
}

const seedBacklogJevEnabled = async (page: Page, timeoutMs: number): Promise<void> => {
  await openSettingsDialog(page, timeoutMs)
  await page.getByRole('searchbox', { name: 'Search settings', exact: true }).fill('Jev enabled', { timeout: timeoutMs })
  const jevEnabled = page.getByRole('switch', { name: 'Jev enabled', exact: true })
  await jevEnabled.waitFor({ state: 'visible', timeout: timeoutMs })
  if ((await jevEnabled.getAttribute('aria-checked')) === 'true') {
    await page.keyboard.press('Escape')
    return
  }
  await jevEnabled.click({ timeout: timeoutMs })
  if ((await jevEnabled.getAttribute('aria-checked')) !== 'true') throw new Error('Backlog Jev did not enable in Settings.')
  await page.keyboard.press('Escape')
}

/**
 * Open a former left-nav page through the thread sidebar's fixed rail (docs/ade-ux Phase 3a): the destination tab,
 * then its section in the list. Resolves false when the rail is absent (free docking, native sidebar), so the caller
 * keeps its older path.
 */
const openThroughRail = async (page: Page, timeoutMs: number, target: { readonly destination: string; readonly section: string }): Promise<boolean> => {
  const tab = page.getByRole('tablist', { name: 'Destinations', exact: true }).getByRole('tab', { name: target.destination, exact: true })
  if (!(await tab.isVisible())) return false
  await tab.click({ timeout: timeoutMs })
  // Settings opens its page with that click, and the column folds to the rail while the page shows; its own rail item
  // opens the list again (round five B1).
  const folded = page.locator('nav[data-stage-folded]')
  await folded.waitFor({ state: 'visible', timeout: 1_500 }).catch(() => undefined)
  if (await folded.isVisible()) {
    await tab.click({ timeout: timeoutMs })
    await folded.waitFor({ state: 'detached', timeout: timeoutMs })
    // The opening column animates its width and moves between the frame's columns: a click before it settles is lost.
    await page
      .locator('[data-animating]')
      .waitFor({ state: 'detached', timeout: timeoutMs })
      .catch(() => undefined)
  }
  await page
    .getByRole('navigation', { name: `${target.destination} pages`, exact: true })
    .getByRole('button', { name: target.section, exact: true })
    .click({ timeout: timeoutMs })
  return true
}

const openAIAccountsPanel = async (page: Page, timeoutMs: number): Promise<void> => {
  const wizard = page.locator('[data-setup-wizard]')
  // A fresh profile opens the wizard shortly after boot, over the AI accounts page's header actions: wait for it briefly.
  await wizard.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => undefined)
  // The onboarding wizard's dismiss button was Skip; since the tour it is Don't show again. Either closes it for good.
  if (await wizard.isVisible()) await wizard.getByRole('button', { name: /^(?:Skip|Don't show again)$/u }).click({ timeout: timeoutMs })
  const accounts = page.getByRole('complementary', { name: 'Provider accounts' })
  if (await accounts.isVisible()) return
  if (await openThroughRail(page, timeoutMs, { destination: 'Settings', section: 'AI accounts' })) {
    await accounts.waitFor({ state: 'visible', timeout: timeoutMs })
    return
  }

  const globalPanel = page
    .getByRole('navigation', { name: 'Global panels', exact: true })
    .or(
      page
        .locator('[data-sidebar-workbench-source="dshfiles-thread-sidebar.workbench-navigation"]')
        .getByRole('navigation', { name: 'Navigation', exact: true }),
    )
    .getByRole('button', { name: AI_ACCOUNTS_BUTTON_NAME, exact: true })
  if (await globalPanel.isVisible()) await globalPanel.click({ timeout: timeoutMs })
  else {
    await openSettingsDialog(page, timeoutMs)
    await page.getByRole('dialog').getByRole('button', { name: AI_ACCOUNTS_SETTINGS_NAME, exact: true }).click({ timeout: timeoutMs })
    await page.getByRole('button', { name: 'Open AI Accounts', exact: true }).click({ timeout: timeoutMs })
  }
  await accounts.waitFor({ state: 'visible', timeout: timeoutMs })
}

const openSeedThreadComposer = async (page: Page, timeoutMs: number) => {
  const composer = fakeProviderComposer(page)
  if (await composer.isVisible()) return composer
  await page.getByRole('button', { name: NEW_THREAD_START_BUTTON_NAME }).first().click({ timeout: timeoutMs })
  // A local draft may show only its project chooser; a Host-backed blank already
  // has a bound Session and uses the ordinary thread composer instead.
  const draft = composer.or(page.getByRole('button', { name: /^Choose (?:project|workspace)$/u })).first()
  const composerAppeared = await draft.waitFor({ state: 'visible', timeout: Math.min(timeoutMs, 1_000) }).then(
    () => true,
    error => {
      if (error instanceof Error && error.name === 'TimeoutError') return false
      throw error
    },
  )
  if (!composerAppeared) await page.getByRole('treeitem').filter({ hasText: 'New Session' }).last().click({ timeout: timeoutMs })
  await draft.waitFor({ state: 'visible', timeout: timeoutMs })
  return composer
}

/** Choose a project only on an unbound draft; a materialized Session already owns its cwd. */
const prepareFakeProviderComposer = async (page: Page, projectName: string, timeoutMs: number): Promise<void> => {
  await openSeedThreadComposer(page, timeoutMs)
  const projectButton = page.getByRole('button', { name: /^Choose (?:project|workspace)$/u })
  if ((await projectButton.isVisible()) && (await projectButton.textContent())?.trim() !== projectName) {
    await projectButton.click({ timeout: timeoutMs })
    // The native picker is a menu; @dshfiles/jj-integration replaces it with a searchable list.
    const search = page.getByRole('textbox', { name: 'Search projects or enter a folder path', exact: true })
    await page.getByRole('menuitem', { name: projectName, exact: true }).or(search).first().waitFor({ state: 'visible', timeout: timeoutMs })
    if (await search.isVisible()) {
      await search.fill(projectName, { timeout: timeoutMs })
      await page.getByRole('option', { name: projectName }).first().waitFor({ state: 'visible', timeout: timeoutMs })
      await page.keyboard.press('Enter')
    } else await page.getByRole('menuitem', { name: projectName, exact: true }).click({ timeout: timeoutMs })
  }
  await fakeProviderComposer(page).waitFor({ state: 'visible', timeout: timeoutMs })
}

const chooseFakeProviderModel = async (input: { readonly page: Page; readonly timeoutMs: number; readonly modelId?: string }): Promise<void> => {
  const modelId = input.modelId ?? FAKE_COMMAND_CODE_MODEL
  const modelPicker = input.page.getByRole('button', { name: /^(?:Select model|.+,\s*reasoning)/u }).first()
  const currentModelLabel = (await modelPicker.getAttribute('aria-label')) ?? ''
  if (currentModelLabel.includes(modelId)) return

  await modelPicker.click({ timeout: Math.min(input.timeoutMs, 5_000) })
  const modelList = input.page.getByRole('listbox', { name: 'Models and accounts', exact: true })
  const hasModelEffortPicker = (await modelList.count()) > 0
  // The native menu uses the full route id. The model picker marks each option with its model id (data-model-id); an
  // older picker names the option "<model>, <account>". Neither depends on how the picker draws the name.
  const bareModelId = modelId.slice(modelId.indexOf('/') + 1)
  const escapedModelId = bareModelId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const routeOption = input.page
    .getByRole('menuitemradio', { name: modelId, exact: true })
    .or(modelList.locator(`[data-model-picker-option][data-model-id=${JSON.stringify(bareModelId)}]`))
    .or(modelList.getByRole('option', { name: new RegExp(`^${escapedModelId},\\s`, 'u') }))
  await routeOption.first().waitFor({ state: 'visible', timeout: input.timeoutMs })
  await routeOption.first().click({ timeout: input.timeoutMs })

  if (hasModelEffortPicker) {
    await input.page.keyboard.press('Escape')
    await modelPicker.waitFor({ state: 'visible', timeout: input.timeoutMs })
    const selectedModelLabel = (await modelPicker.getAttribute('aria-label')) ?? ''
    if (!selectedModelLabel.includes(bareModelId)) {
      throw new ScratchError('seed-failed', `The model picker kept ${selectedModelLabel || 'no model'} selected.`, 'Check the AI Accounts panel.')
    }
  }
}

/** A call that runs long enough to watch a live tool-call counter, then settles. */
const TOOL_CALL_DIRECTIVE = `[[call bash ${JSON.stringify({ command: 'sleep 3 && echo tool-call-thread', description: 'Wait three seconds' })}]]`
const JEV_SETUP_CHAT_PROMPT = 'Can you help me set up Jev?'
const REBASE_READY_THREAD_MESSAGE = 'Seeded thread to rebase'
const PENDING_RESTART_MARKER = '\n// dshx dev seed: pending restart\n'
/** thread-sidebar reports pending Host updates, so its own Host entry is the one a seeded rebuild changes. */
const PENDING_RESTART_PLUGIN = '@dshfiles/thread-sidebar'

const runJj = (input: {
  readonly cwd: string
  readonly home: string
  readonly args: readonly string[]
  readonly purpose: string
  readonly hint?: string
}): string => {
  const result = spawnSync('jj', ['--color=never', '--no-pager', ...input.args], {
    cwd: input.cwd,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: input.home,
      XDG_CONFIG_HOME: join(input.home, 'config'),
      JJ_USER: 'Scratch DSH',
      JJ_EMAIL: 'scratch-dsh@example.invalid',
    },
    encoding: 'utf8',
    timeout: 20_000,
  })
  if (result.error !== undefined || result.status !== 0) {
    throw new ScratchError(
      'project-seed-failed',
      `jj ${input.args[0] ?? ''} failed while ${input.purpose}: ${result.stderr ?? result.error?.message ?? ''}`,
      input.hint ?? 'Install jj, or pass --project <dir> to register an existing folder.',
    )
  }
  return result.stdout
}

/** A jj repository with a `main` bookmark, so jj-integration's destination bar has a bookmark and isolation to show. */
const seedSampleProject = async (home: string): Promise<string> => {
  const project = join(home, 'projects', 'sample')
  await mkdir(project, { recursive: true })
  await writeFile(join(project, 'README.md'), '# Sample\n\nScratch project created by dshx dev up.\n')
  const skillDirectory = join(home, 'skills', 'e2e-skill-mentions')
  await mkdir(skillDirectory, { recursive: true })
  await writeFile(
    join(skillDirectory, 'SKILL.md'),
    `---\nname: e2e-skill-mentions\ndescription: Deterministic fixture for @ skill autocomplete.\nuser-invocable: true\ndisable-model-invocation: true\n---\nUsed only by the autocomplete scratch journey.\n`,
  )
  for (const args of [
    ['git', 'init', '--no-colocate'],
    ['describe', '--message', 'Sample project'],
    ['bookmark', 'create', 'main', '--revision', '@'],
    ['new'],
  ]) {
    runJj({ cwd: project, home, args, purpose: 'seeding the sample project' })
  }
  return project
}

const seedSharedWorkspaces = async (input: Pick<ScratchState, 'home' | 'project'>): Promise<void> => {
  const sample = join(input.home, 'projects', 'sample')
  if (!input.project.ownedByScratch || (await realpath(input.project.path)) !== (await realpath(sample))) {
    throw new ScratchError('seed-needs-sample', 'Seed shared-workspaces needs the disposable sample project.', 'Start a scratch DSH without --project.')
  }
  const parent = join(input.home, 'projects', 'shared-workspaces')
  await mkdir(parent, { recursive: true })
  const workspaceJj = (command: { readonly cwd: string; readonly args: readonly string[]; readonly purpose: string }): string =>
    runJj({ ...command, home: input.home, hint: 'Check jj is installed, or run dshx dev down and start a fresh scratch instance without --project.' })
  const names = workspaceJj({ cwd: sample, args: ['workspace', 'list', '-T', 'name ++ "\\n"'], purpose: 'listing sample workspaces' }).split('\n')
  for (let index = 1; index <= 5; index += 1) {
    const name = `review-0${index}`
    const path = join(parent, name)
    if (!names.includes(name)) {
      workspaceJj({ cwd: sample, args: ['workspace', 'add', '--name', name, '--revision', '@', path], purpose: 'creating sample workspaces' })
    }
    workspaceJj({ cwd: path, args: ['edit', 'default@'], purpose: 'sharing the sample working copy' })
  }
}

/**
 * Start a thread in its own jj workspace through the New thread screen, then stand in for the agent's edit with a
 * described revision in that workspace, so the Rebase action is available.
 */
const seedRebaseReadyThread = async (state: ScratchState, page: Page, timeoutMs: number): Promise<void> => {
  if (!state.bundles.includes('@dshfiles/jj-integration')) {
    throw new ScratchError(
      'seed-needs-plugin',
      'Seed rebase-ready-thread needs @dshfiles/jj-integration.',
      'Run "dshx dev down" then "dshx dev up --plugin @dshfiles/jj-integration ...".',
    )
  }
  // An open right pane (an earlier walk's Changes view) leaves the New thread screen a narrow column, where the project
  // and workspace choices fold into one menu; this seed drives the two separate choices, so it closes the pane first.
  const closePane = page.getByRole('button', { name: 'Close pane', exact: true }).filter({ visible: true })
  for (let attempt = 0; attempt < 4 && (await closePane.count()) > 0; attempt += 1) await closePane.first().click({ timeout: timeoutMs })
  const projectButton = page.getByRole('button', { name: /^Choose (?:project|workspace)$/u })
  // A started thread left on screen (a second walk of this seed) has a composer too, but no project or workspace
  // choice: this seed needs the New thread screen.
  if (!(await projectButton.isVisible()) && (await fakeProviderComposer(page).isVisible())) {
    await page.getByRole('button', { name: NEW_THREAD_START_BUTTON_NAME }).first().click({ timeout: timeoutMs })
    await projectButton.waitFor({ state: 'visible', timeout: timeoutMs })
  }
  const composer = await openSeedThreadComposer(page, timeoutMs)
  const projectName = basename(state.project.path)
  if ((await projectButton.textContent())?.trim() !== projectName) {
    await projectButton.click({ timeout: timeoutMs })
    await page.getByRole('textbox', { name: 'Search projects or enter a folder path', exact: true }).fill(projectName, { timeout: timeoutMs })
    await page.getByRole('option', { name: projectName }).first().waitFor({ state: 'visible', timeout: timeoutMs })
    await page.keyboard.press('Enter')
  }
  const workspacePicker = page.getByRole('button', { name: /^Workspace: / })
  if (!/^Workspace: Own workspace/u.test((await workspacePicker.getAttribute('aria-label', { timeout: timeoutMs })) ?? '')) {
    await workspacePicker.click({ timeout: timeoutMs })
    await page.getByRole('option', { name: /^Own workspace/ }).click({ timeout: timeoutMs })
  }
  // rich-composer's chip names the project and carries the thread workspace's folder on a data attribute (b:212a); the
  // stock composer still reads "<project> · thread-xxxxxx".
  const projectSegment = page.locator('[data-run-segment="project"][data-thread-workspace]').filter({ visible: true }).first()
  const stockLabel = new RegExp(`^${projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · (thread-[\\w-]+)$`)
  const deadline = Date.now() + timeoutMs
  let threadName: string | undefined
  while (threadName === undefined && Date.now() < deadline) {
    threadName =
      (await projectSegment.count()) > 0
        ? /^thread-[\w-]+$/u.exec((await projectSegment.getAttribute('data-thread-workspace').catch(() => null)) ?? '')?.[0]
        : stockLabel.exec((await projectButton.textContent())?.trim() ?? '')?.[1]
    if (threadName === undefined) await page.waitForTimeout(250)
  }
  if (threadName === undefined) {
    throw new ScratchError(
      'seed-failed',
      'The workspace toggle did not provision a thread workspace.',
      'Run "dshx dev open jj-integration/thread-destination".',
    )
  }
  const knownWorkspaces = await page
    .locator('[data-workspace-place="own"][data-workspace-name]')
    .evaluateAll(controls => controls.flatMap(control => control.getAttribute('data-workspace-name') ?? []))
  await composer.fill(REBASE_READY_THREAD_MESSAGE)
  await composer.press('Enter')
  await page
    .getByRole('navigation', { name: THREAD_HIERARCHY_NAVIGATION_NAME, exact: true })
    .filter({ hasText: REBASE_READY_THREAD_MESSAGE })
    .waitFor({ state: 'visible', timeout: timeoutMs })
  // The send can land in another prepared workspace than the one the composer named while the draft was written (a
  // reused spare keeps its own folder), so the new thread's header control says where it really works. Earlier
  // threads stay mounted in their tabs, so only a workspace no control named before the send counts.
  const landedName = await page
    .waitForFunction(
      known => {
        for (const control of document.querySelectorAll('[data-workspace-place="own"][data-workspace-name]')) {
          const name = control.getAttribute('data-workspace-name')
          if (name !== null && !known.includes(name)) return name
        }
        return null
      },
      knownWorkspaces,
      { timeout: Math.min(timeoutMs, 20_000) },
    )
    .then(
      handle => handle.jsonValue(),
      () => null,
    )
  const threadPath = join(
    dirname(state.project.path),
    `${projectName}-threads`,
    landedName !== null && /^thread-[\w-]+$/u.test(landedName) ? landedName : threadName,
  )
  if (
    !(await stat(threadPath).then(
      info => info.isDirectory(),
      () => false,
    ))
  ) {
    throw new ScratchError('seed-failed', `The thread workspace ${threadPath} does not exist.`, 'Check jj-integration threadsDirectory in the scratch profile.')
  }
  // Named after its workspace: once a walk lands this file on main, the same text in the next thread would be no change.
  await writeFile(join(threadPath, 'seeded-work.md'), `Work a scratch thread is ready to rebase (${basename(threadPath)}).\n`)
  runJj({ cwd: threadPath, home: state.home, args: ['describe', '--message', 'Seeded work to rebase'], purpose: 'describing the seeded thread work' })
}

/** The scratch profile links owned bundles, so this changes the checkout's build output until `down` restores it. */
const seedPendingRestart = async (state: ScratchState): Promise<string> => {
  if (!state.bundles.includes(PENDING_RESTART_PLUGIN)) {
    throw new ScratchError(
      'seed-needs-plugin',
      `Seed pending-restart needs ${PENDING_RESTART_PLUGIN}.`,
      `Run "dshx dev down" then "dshx dev up --plugin ${PENDING_RESTART_PLUGIN} ...".`,
    )
  }
  const hostEntry = join(DSHFILES_ROOT, 'plugins', PENDING_RESTART_PLUGIN, 'dist', 'index.js')
  const source = await readFile(hostEntry, 'utf8')
  if (!source.endsWith(PENDING_RESTART_MARKER)) await writeFile(hostEntry, `${source}${PENDING_RESTART_MARKER}`)
  return hostEntry
}

/** Undo `seed pending-restart`: the restored file, or undefined when it no longer carries the seed. */
const restorePendingRestart = async (state: ScratchState, dryRun: boolean): Promise<string | undefined> => {
  const hostEntry = state.seeds?.find(applied => applied.seed === 'pending-restart')?.changedFile
  if (hostEntry === undefined) return undefined
  const source = await readFile(hostEntry, 'utf8').catch(() => '')
  if (!source.endsWith(PENDING_RESTART_MARKER)) return undefined
  if (!dryRun) await writeFile(hostEntry, source.slice(0, -PENDING_RESTART_MARKER.length))
  return hostEntry
}

const FAKE_PROVIDER_ACCOUNTS_FILE = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({ instanceId: Schema.String, displayName: Schema.String, apiKeyEnv: Schema.String, apiBaseUrl: Schema.String, enabled: Schema.Boolean }),
  ),
})

type FakeProviderAccount = Schema.Schema.Type<typeof FAKE_PROVIDER_ACCOUNTS_FILE>['accounts'][number]

/** What ai-accounts persisted for the fake route, read from its store in the scratch home: the panel's draft can differ. */
const readFakeProviderAccount = async (home: string): Promise<FakeProviderAccount | undefined> => {
  const source = await readFile(join(home, 'plugins', 'ai-accounts', 'accounts.json'), 'utf8').catch(() => '')
  let json: JsonValue
  // The store is rewritten in place; a read mid-write is not JSON yet and counts as no account.
  try {
    json = decodeJson(jsonValueSchema, source)
  } catch {
    return undefined
  }
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(FAKE_PROVIDER_ACCOUNTS_FILE)(json))
  return parsed?.accounts.find(account => account.instanceId === FAKE_PROVIDER_ROUTE_SLUG)
}

const waitForFakeProviderAccount = async (input: {
  readonly home: string
  readonly timeoutMs: number
  readonly expected: string
  readonly matches: (account: FakeProviderAccount | undefined) => boolean
}): Promise<void> => {
  const deadline = Date.now() + input.timeoutMs
  for (;;) {
    const account = await readFakeProviderAccount(input.home)
    if (input.matches(account)) return
    if (Date.now() > deadline) {
      throw new ScratchError(
        'seed-failed',
        `AI Accounts never saved ${input.expected} for ${FAKE_PROVIDER_ROUTE_SLUG}.`,
        `Read ${join(input.home, 'plugins', 'ai-accounts', 'accounts.json')} and the AI Accounts panel.`,
      )
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

/** A second seed run reuses the provider the first one started: the account it configured points at that port. */
const startFakeProvider = async (
  state: ScratchState,
  timeoutMs: number,
): Promise<{ readonly baseUrl: string; readonly process: NonNullable<ScratchState['fakeProvider']> }> => {
  const readyFile = join(state.stateDir, 'fake-provider.ready')
  const urlStringSchema = Schema.String.check(
    Schema.makeFilter(value => {
      try {
        new URL(value)
        return true
      } catch {
        return false
      }
    }),
  )
  const readBaseUrl = async () => Option.getOrUndefined(Schema.decodeUnknownOption(urlStringSchema)((await readFile(readyFile, 'utf8').catch(() => '')).trim()))
  const current = (await ScratchStateRuntime.read(state.stateDir, state.name)).fakeProvider
  if (current !== undefined && ScratchStateRuntime.ownedProcessStatus(current) === 'running') {
    const ready = await readBaseUrl()
    if (ready !== undefined) return { baseUrl: ready, process: current }
  }
  await rm(readyFile, { force: true })
  const log = join(state.stateDir, 'fake-provider.log')
  // It outlives this command, so its owner is the instance's watchdog: the provider stops with the instance it serves.
  const watchdogStartedAt = state.watchdog === undefined ? undefined : ScratchRegistry.processStartedAt(state.watchdog.pid)
  const pid =
    state.watchdog === undefined || watchdogStartedAt === undefined
      ? ScratchStateRuntime.spawnDetached(process.execPath, [fakeProviderScript, readyFile], { cwd: state.stateDir, env: process.env, log })
      : spawnGuardedDetached({
          command: process.execPath,
          args: [fakeProviderScript, readyFile],
          owner: { ownerPid: state.watchdog.pid, ownerStartedAt: watchdogStartedAt, workspace: DSHFILES_ROOT },
          pipe: false,
          cwd: state.stateDir,
          env: process.env,
          log,
        }).pid
  const providerProcess = { pid, signature: [fakeProviderScript, readyFile] }
  await ScratchStateRuntime.trackFakeProvider(state, providerProcess)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    // The file holds one line once the server listens; a partial write fails the URL check and is read again.
    const ready = await readBaseUrl()
    if (ready !== undefined) return { baseUrl: ready, process: providerProcess }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new ScratchError('seed-failed', 'The fake model provider did not start.', `Read ${join(state.stateDir, 'fake-provider.log')}.`)
}

const openAccountAdvanced = async (page: Page, timeoutMs: number): Promise<void> => {
  const account = page.getByRole('region', { name: 'Selected account', exact: true })
  await account.getByRole('tab', { name: 'Settings', exact: true }).click({ timeout: timeoutMs })
  const advanced = account.locator('details').filter({ has: page.getByText('Advanced settings', { exact: true }) })
  if ((await advanced.getAttribute('open')) === null) await advanced.locator('summary').click({ timeout: timeoutMs })
  await account.getByRole('heading', { name: 'Runtime paths', exact: true }).waitFor({ state: 'visible', timeout: timeoutMs })
}

const setFakeProviderRouteSlug = async (page: Page, timeoutMs: number): Promise<void> => {
  const routeSlug = page.getByRole('textbox', { name: 'Route slug', exact: true }).last()
  if ((await routeSlug.inputValue({ timeout: timeoutMs })) === FAKE_PROVIDER_ROUTE_SLUG) return
  const previousEditor = await routeSlug.elementHandle({ timeout: timeoutMs })
  if (previousEditor === null) throw new ScratchError('seed-failed', 'The selected account route editor disappeared.', 'Open the account Settings again.')
  try {
    await routeSlug.fill(FAKE_PROVIDER_ROUTE_SLUG, { timeout: timeoutMs })
    await routeSlug.blur()
    await page
      .getByRole('status')
      .filter({ hasText: `Renamed to ${FAKE_PROVIDER_ROUTE_SLUG}.` })
      .first()
      .waitFor({ state: 'visible', timeout: timeoutMs })
    // AccountDetail is keyed by saved selectedId, but its section lives in the
    // parent. Wait for the old keyed editor to detach, not an invented Models reset.
    // Reopen the new detail once its identity commit has actually reached the UI.
    await page.waitForFunction(editor => !editor.isConnected, previousEditor, { timeout: timeoutMs })
  } finally {
    await previousEditor.dispose()
  }
  await openAccountAdvanced(page, timeoutMs)
}

/**
 * Open the fake route's account in the editor, adding it on the first run. A rename saves on blur and another field's
 * blur saves the whole draft at once, so the slug must land before any other field is touched: two overlapping saves
 * let the stale one win, leaving the account on the default key name and an empty base URL.
 */
const openFakeProviderAccount = async (input: {
  readonly state: ScratchState
  readonly page: Page
  readonly timeoutMs: number
  readonly baseUrl: string
  readonly apiKey: string
}): Promise<string> => {
  const { page, timeoutMs } = input
  const accounts = page.getByRole('complementary', { name: 'Provider accounts' })
  const existing = await readFakeProviderAccount(input.state.home)
  if (existing !== undefined) {
    await accounts
      .getByRole('listitem')
      .filter({ has: page.getByText(existing.displayName, { exact: true }) })
      .getByRole('button')
      .first()
      .click({ timeout: timeoutMs })
    await page.getByRole('heading', { name: existing.displayName, exact: true }).last().waitFor({ state: 'visible', timeout: timeoutMs })
    await openAccountAdvanced(page, timeoutMs)
    await setFakeProviderRouteSlug(page, timeoutMs)
    return existing.displayName
  }
  await page.getByRole('button', { name: 'Add account', exact: true }).first().click({ timeout: timeoutMs })
  await page
    .getByRole('dialog', { name: 'Add account', exact: true })
    .getByRole('button', { name: 'Command Code account', exact: true })
    .click({ timeout: timeoutMs })
  // New accounts are provisional. Configure loopback before entering even a synthetic credential.
  const initialKeyDialog = page.getByRole('dialog', { name: 'Connect Command Code', exact: true })
  await initialKeyDialog.waitFor({ state: 'visible', timeout: timeoutMs })
  const accountName = (await initialKeyDialog.getByText(/^Command Code \d+$/u, { exact: true }).innerText()).trim()
  const connection = initialKeyDialog.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^Connection settings$/u }) })
  await connection.locator('summary').click({ timeout: timeoutMs })
  await initialKeyDialog.getByRole('textbox', { name: 'API base URL', exact: true }).fill(input.baseUrl, { timeout: timeoutMs })
  await initialKeyDialog.getByRole('button', { name: 'Apply connection settings', exact: true }).click({ timeout: timeoutMs })
  await connection.locator('form').waitFor({ state: 'hidden', timeout: timeoutMs })
  await initialKeyDialog.getByRole('textbox', { name: 'API key value', exact: true }).fill(input.apiKey, { timeout: timeoutMs })
  await initialKeyDialog.getByRole('button', { name: 'Verify and add account', exact: true }).click({ timeout: timeoutMs })
  await initialKeyDialog.waitFor({ state: 'hidden', timeout: timeoutMs })
  await page.getByRole('heading', { name: accountName, exact: true }).last().waitFor({ state: 'visible', timeout: timeoutMs })
  await openAccountAdvanced(page, timeoutMs)
  await setFakeProviderRouteSlug(page, timeoutMs)
  return accountName
}

/**
 * Point a Command Code account at a loopback fake provider (ai-accounts) and start a New thread whose model is that
 * account's, so a seed can drive one deterministic turn through the real provider path. Safe to rerun against the same
 * instance: it finds the account a failed run left behind and finishes its configuration.
 */
const configureFakeProviderThread = async (input: {
  readonly state: ScratchState
  readonly page: Page
  readonly seed: string
  readonly timeoutMs: number
  readonly apiKey?: string
}): Promise<NonNullable<ScratchState['fakeProvider']>> => {
  const { state, page, timeoutMs } = input
  if (!state.bundles.includes('@dshfiles/ai-accounts')) {
    throw new ScratchError(
      'seed-needs-plugin',
      `Seed ${input.seed} needs @dshfiles/ai-accounts.`,
      'Run "dshx dev down" then "dshx dev up --plugin @dshfiles/ai-accounts ...".',
    )
  }
  const fake = await startFakeProvider(state, timeoutMs)
  // A thread-panel facet an earlier reach opened (Traces, Requests, Jobs…) keeps the right pane open across pages and
  // halves the AI accounts page; its narrow layout hides the controls this seed drives. Close the pane first.
  await page
    .locator('[data-workbench-region="right"]')
    .getByRole('button', { name: 'Close pane', exact: true })
    .filter({ visible: true })
    .first()
    .click({ timeout: 1_500 })
    .catch(() => undefined)
  await openAIAccountsPanel(page, timeoutMs)
  const accountName = await openFakeProviderAccount({ state, page, timeoutMs, baseUrl: fake.baseUrl, apiKey: input.apiKey ?? 'dshx-dev-fake-key' })
  const current = await readFakeProviderAccount(state.home)
  if (current === undefined || current.apiKeyEnv.trim() === '')
    throw new ScratchError('seed-failed', 'The verified fake account has no credential reference.', 'Inspect the scratch account metadata.')
  const baseUrl = page.getByRole('textbox', { name: 'API base URL', exact: true }).last()
  const deadline = Date.now() + timeoutMs
  // A re-read of the store can still replace the draft under the fields; the edit is typed again until it is saved.
  for (;;) {
    await baseUrl.fill(fake.baseUrl, { timeout: timeoutMs })
    await baseUrl.blur()
    const saved = await waitForFakeProviderAccount({
      home: state.home,
      timeoutMs: Math.min(5_000, Math.max(0, deadline - Date.now())),
      expected: `verified key reference and base URL ${fake.baseUrl}`,
      matches: account => account?.apiKeyEnv === current.apiKeyEnv && account.apiBaseUrl === fake.baseUrl,
    }).then(
      () => true,
      (error: unknown) => {
        if (Date.now() > deadline) throw error
        return false
      },
    )
    if (saved) break
  }
  await page
    .getByRole('button', { name: /^(?:Set up key…|Replace or import key…)$/u })
    .last()
    .click({ timeout: timeoutMs })
  const keyDialog = page.getByRole('dialog', { name: `Configure ${accountName} key`, exact: true })
  await keyDialog.getByRole('textbox', { name: 'API key value', exact: true }).fill(input.apiKey ?? 'dshx-dev-fake-key', { timeout: timeoutMs })
  await keyDialog.getByRole('button', { name: /^(?:Store key|Replace key)$/u }).click({ timeout: timeoutMs })
  await keyDialog.waitFor({ state: 'hidden', timeout: timeoutMs })
  const enabled = page.getByRole('region', { name: 'Selected account', exact: true }).getByRole('switch', { name: 'Show this account', exact: true })
  if ((await enabled.getAttribute('aria-checked')) !== 'true') await enabled.click({ timeout: timeoutMs })
  await waitForFakeProviderAccount({ home: state.home, timeoutMs, expected: 'an enabled loopback model route', matches: account => account?.enabled === true })
  await page.keyboard.press('Escape')

  await prepareFakeProviderComposer(page, basename(state.project.path), timeoutMs)
  await chooseFakeProviderModel({ page, timeoutMs, modelId: `${FAKE_PROVIDER_ROUTE_SLUG}/${FAKE_COMMAND_CODE_MODEL_ID}` })
  return fake.process
}

const sendFakeProviderTurn = async (page: Page, prompt: string, timeoutMs: number): Promise<void> => {
  const composer = fakeProviderComposer(page)
  await composer.fill(prompt, { timeout: timeoutMs })
  await composer.press('Enter')
}

/** Only the on-screen result proves the current seeded conversation has settled. */
const waitForToolCallResult = async (page: Page, timeoutMs: number): Promise<void> => {
  await page
    .getByText('Tool finished.', { exact: true })
    // Fixed conversation tabs retain hidden histories; an earlier result is not
    // readiness evidence for the newly seeded visible conversation.
    .filter({ visible: true })
    .first()
    .waitFor({ state: 'visible', timeout: timeoutMs })
}

/** A thread whose model calls `bash` for a few seconds, so tool-call cards with real call and result times exist. */
const seedToolCallThread = async (state: ScratchState, page: Page, timeoutMs: number): Promise<NonNullable<ScratchState['fakeProvider']>> => {
  const process = await configureFakeProviderThread({ state, page, seed: 'tool-call-thread', timeoutMs })
  await sendFakeProviderTurn(page, TOOL_CALL_DIRECTIVE, timeoutMs)
  await waitForToolCallResult(page, timeoutMs + 10_000)
  return process
}

const seedQueuePreviewThread = async (state: ScratchState, page: Page, timeoutMs: number): Promise<NonNullable<ScratchState['fakeProvider']>> => {
  const process = await configureFakeProviderThread({ state, page, seed: 'queue-preview-thread', timeoutMs })
  await sendFakeProviderTurn(page, '[[title Queue source]] [[hold]]', timeoutMs)
  await page.getByText('Queue source', { exact: true }).first().waitFor({ state: 'visible', timeout: timeoutMs })
  const composer = page.getByRole('textbox', { name: /^Message or run a task, \/ commands, @ files or (?:threads|sessions)$/u })
  await composer.fill('first queued, with an image and a file', { timeout: timeoutMs })
  await page
    .locator('[data-composer-card] input[type="file"]')
    .first()
    .setInputFiles([
      join(DSHFILES_ROOT, 'tooling/dshx/e2e/fixtures/attachments/red.png'),
      join(DSHFILES_ROOT, 'tooling/dshx/e2e/fixtures/attachments/note.txt'),
    ])
  await page.getByRole('button', { name: 'Remove image red.png', exact: true }).waitFor({ state: 'visible', timeout: timeoutMs })
  await page.getByRole('button', { name: 'Remove file note.txt', exact: true }).waitFor({ state: 'visible', timeout: timeoutMs })
  const deadline = Date.now() + timeoutMs
  for (;;) {
    await composer.press('Enter', { timeout: timeoutMs })
    if ((await composer.textContent())?.trim() === '') break
    if (Date.now() > deadline) throw new ScratchError('seed-failed', 'The queue preview message did not submit.', 'Check the scratch composer upload state.')
    await page.waitForTimeout(250)
  }
  await page.getByRole('group', { name: '2 attachments', exact: true }).waitFor({ state: 'visible', timeout: timeoutMs })
  return process
}

const seedJevSetupChatThread = async (state: ScratchState, page: Page, timeoutMs: number): Promise<NonNullable<ScratchState['fakeProvider']>> => {
  const process = await configureFakeProviderThread({ state, page, seed: 'jev-setup-chat-thread', timeoutMs })
  await sendFakeProviderTurn(page, JEV_SETUP_CHAT_PROMPT, timeoutMs)
  await page.getByText('Answered by', { exact: false }).last().waitFor({ state: 'visible', timeout: timeoutMs })
  return process
}

/** Seed a model-selected thread whose loopback provider rejects the key, so the next turn fails. */
const seedQuotaBlockedThread = async (state: ScratchState, page: Page, timeoutMs: number): Promise<NonNullable<ScratchState['fakeProvider']>> => {
  const process = await configureFakeProviderThread({
    state,
    page,
    seed: 'quota-blocked-thread',
    timeoutMs,
    apiKey: 'dshx-dev-fake-key-EXHAUSTED',
  })
  await sendFakeProviderTurn(page, 'Recover this turn on another available route.', timeoutMs)
  await page.getByText("Your current account's usage limit is exhausted", { exact: false }).waitFor({ state: 'visible', timeout: timeoutMs })
  return process
}

const seedCredentialRecovery = (state: ScratchState, page: Page, timeoutMs: number): Promise<NonNullable<ScratchState['fakeProvider']>> =>
  configureFakeProviderThread({ state, page, seed: 'credential-recovery', timeoutMs, apiKey: 'dshx-dev-fake-MISSING' })

const FAKE_SECRET_CLI = join(DSHFILES_ROOT, 'tooling', 'dshx', 'e2e', 'support', 'fake-secret-cli.mjs')

/** Synthetic aliases for the scratch project: one global, a project alias in two environments, one machine-local. */
const fakeSecretStore = (project: string): string => {
  const row = (fields: {
    readonly alias: string
    readonly scope: string
    readonly root: string | null
    readonly environment: string
    readonly item: string
    readonly source: string
  }) => ({
    ...fields,
    field: 'password',
  })
  return `${JSON.stringify(
    {
      rows: [
        row({ alias: 'GITHUB_TOKEN', scope: 'global', root: null, environment: 'prod', item: 'item-github', source: 'github' }),
        row({ alias: 'DB_PASSWORD', scope: 'project', root: project, environment: 'prod', item: 'item-db-prod', source: 'postgres' }),
        row({ alias: 'DB_PASSWORD', scope: 'project', root: project, environment: 'dev', item: 'item-db-dev', source: 'postgres' }),
        row({ alias: 'LOCAL_TOKEN', scope: 'local', root: project, environment: 'prod', item: 'item-local', source: 'laptop' }),
      ],
      vault: {
        'item-github': 'scratch-fake-github-value',
        'item-db-prod': 'scratch-fake-db-prod-value',
        'item-db-dev': 'scratch-fake-db-dev-value',
        'item-local': 'scratch-fake-local-value',
      },
    },
    null,
    2,
  )}\n`
}

/**
 * Install the e2e fake `secret` CLI in the scratch home with a synthetic store for `project`, so a Host started with
 * the returned directory first on PATH never reaches a real vault. Returns that directory.
 */
export const installFakeSecretCli = async (input: { readonly home: string; readonly project: string }): Promise<string> => {
  const bin = join(input.home, 'fake-secret-cli')
  await mkdir(bin, { recursive: true })
  await copyFile(FAKE_SECRET_CLI, join(bin, 'secret'))
  await chmod(join(bin, 'secret'), 0o755)
  await writeFile(join(bin, 'store.json'), fakeSecretStore(input.project), { mode: 0o600 })
  return bin
}

const CHAT_REFERENCE_PROMPT = '[[answer Trunk is `jj:main` here]]'
const CHAT_REFERENCE_LINK = 'Jujutsu bookmark: Sample project (main)'

/**
 * A thread whose assistant answer holds an explicit `` `jj:main` `` code span, so the chat link exists in a real
 * rendered transcript before the walk clicks it. Waits for the link itself: marking it is what the walk proves.
 */
const seedChatReferenceThread = async (state: ScratchState, page: Page, timeoutMs: number): Promise<NonNullable<ScratchState['fakeProvider']>> => {
  if (!state.bundles.includes('@dshfiles/jujutsu')) {
    throw new ScratchError(
      'seed-needs-plugin',
      'Seed chat-reference-thread needs @dshfiles/jujutsu.',
      'Run "dshx dev down" then "dshx dev up --plugin @dshfiles/jujutsu ...".',
    )
  }
  const process = await configureFakeProviderThread({ state, page, seed: 'chat-reference-thread', timeoutMs })
  await sendFakeProviderTurn(page, CHAT_REFERENCE_PROMPT, timeoutMs)
  await page.getByRole('link', { name: CHAT_REFERENCE_LINK, exact: true }).first().waitFor({ state: 'visible', timeout: timeoutMs })
  return process
}

const seedFakeSecretCli = async (state: ScratchState): Promise<void> => {
  if (state.fakeSecretCli === undefined) {
    throw new ScratchError(
      'seed-needs-fake-secret-cli',
      'Seed fake-secret-cli needs a Host started with the fake secret CLI on its PATH.',
      'Run "dshx dev down" then "dshx dev up --fake-secret-cli --plugin @dshfiles/secret-catalog ...".',
    )
  }
  await writeFile(join(state.fakeSecretCli, 'store.json'), fakeSecretStore(state.project.path), { mode: 0o600 })
}

const seedBacklogJevReadyForSetup = async (state: ScratchState, page: Page, timeoutMs: number): Promise<void> => {
  if (!state.bundles.includes('@dshfiles/backlog')) {
    throw new ScratchError(
      'seed-needs-plugin',
      'Seed backlog-jev-enabled needs @dshfiles/backlog.',
      'Run "dshx dev down" then "dshx dev up --plugin @dshfiles/backlog ...".',
    )
  }
  const enabled = page.getByRole('switch', { name: 'Jev enabled', exact: true })
  if (!(await enabled.isVisible())) {
    if (!(await openThroughRail(page, timeoutMs, { destination: 'Settings', section: 'Plugins' })))
      await page
        .getByRole('navigation', { name: 'Global panels', exact: true })
        .getByRole('button', { name: 'Plugins', exact: true })
        .click({ timeout: timeoutMs })
    await page.getByRole('button', { name: 'View @dshfiles/backlog', exact: true }).click({ timeout: timeoutMs })
    await enabled.waitFor({ state: 'visible', timeout: timeoutMs })
  }
  if (!(await enabled.isChecked())) await enabled.click({ timeout: timeoutMs })
  const autoTriage = page.getByRole('switch', { name: 'Auto triage', exact: true })
  if (await autoTriage.isChecked()) await autoTriage.click({ timeout: timeoutMs })
  await page.waitForFunction(
    () =>
      document.querySelector('[data-settings-namespace="dshfiles-backlog"] [data-setting-path="jevEnabled"] [role="switch"]')?.getAttribute('aria-checked') ===
        'true' &&
      document.querySelector('[data-settings-namespace="dshfiles-backlog"] [data-setting-path="autoTriage"] [role="switch"]')?.getAttribute('aria-checked') ===
        'false',
    undefined,
    { timeout: timeoutMs },
  )
}

const seedMultiHostHosts = async (state: ScratchState): Promise<void> => {
  if (!state.bundles.includes('@dshfiles/multi-host')) {
    throw new ScratchError(
      'seed-needs-plugin',
      'Seed multi-host-hosts needs @dshfiles/multi-host.',
      'Run "dshx dev down" then "dshx dev up --plugin @dshfiles/multi-host ...".',
    )
  }
  const createdAt = '2026-10-05T00:00:00.000Z'
  const launchUrl = 'http://127.0.0.1:1/?token=dshx-seed-token'
  const directory = {
    schemaVersion: 2,
    hosts: [
      { schemaVersion: 2, id: 'studio', name: 'Studio', connector: { kind: 'local' }, hidden: false, position: 0, createdAt },
      { schemaVersion: 2, id: 'laptop', name: 'Laptop', connector: { kind: 'local' }, hidden: true, position: 1, createdAt },
      {
        schemaVersion: 2,
        id: 'build-box',
        name: 'Build box',
        connector: { kind: 'ssh', sshTarget: 'build@192.0.2.10' },
        hidden: false,
        position: 2,
        createdAt,
      },
    ],
    runtimes: [
      {
        schemaVersion: 2,
        id: '10000000-0000-4000-8000-000000000001',
        hostId: 'studio',
        name: 'Studio',
        locator: { kind: 'local', launchUrl },
        identity: null,
        originPort: 41_001,
        createdAt,
      },
      {
        schemaVersion: 2,
        id: '10000000-0000-4000-8000-000000000002',
        hostId: 'laptop',
        name: 'Laptop',
        locator: { kind: 'local', launchUrl },
        identity: null,
        originPort: 41_002,
        createdAt,
      },
      {
        schemaVersion: 2,
        id: '10000000-0000-4000-8000-000000000003',
        hostId: 'build-box',
        name: 'Build box',
        locator: { kind: 'ssh', remoteHome: '/home/build/.dsh' },
        identity: null,
        originPort: 41_003,
        createdAt,
      },
    ],
    retiredPorts: [],
  }
  const path = join(state.home, 'plugins', 'multi-host', 'directory.json')
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, `${JSON.stringify(directory, null, 2)}\n`, { mode: 0o600 })
}

const OTLP_SAMPLE_TRACE_ID = '5ca1ab1e0000400080000000000d5e11'

const otlpSampleExport = () => {
  const startNs = BigInt(Date.now() - 60_000) * 1_000_000n
  const at = (offsetMs: number): string => (startNs + BigInt(offsetMs) * 1_000_000n).toString()
  const text = (key: string, value: string) => ({ key, value: { stringValue: value } })
  const span = (input: {
    readonly spanId: string
    readonly parentSpanId?: string
    readonly name: string
    readonly kind: number
    readonly from: number
    readonly to: number
    readonly attributes?: readonly ReturnType<typeof text>[]
    readonly status?: { readonly code: number; readonly message?: string }
    readonly exception?: { readonly at: number; readonly type: string; readonly stacktrace: string }
  }) => ({
    traceId: OTLP_SAMPLE_TRACE_ID,
    spanId: input.spanId,
    ...(input.parentSpanId !== undefined && { parentSpanId: input.parentSpanId }),
    name: input.name,
    kind: input.kind,
    startTimeUnixNano: at(input.from),
    endTimeUnixNano: at(input.to),
    attributes: input.attributes ?? [],
    status: input.status ?? { code: 1 },
    ...(input.exception !== undefined && {
      events: [
        {
          name: 'exception',
          timeUnixNano: at(input.exception.at),
          attributes: [text('exception.type', input.exception.type), text('exception.stacktrace', input.exception.stacktrace)],
        },
      ],
    }),
  })
  return {
    resourceSpans: [
      {
        resource: { attributes: [text('service.name', 'dshx-sample'), text('deployment.environment', 'scratch')] },
        scopeSpans: [
          {
            scope: { name: 'dshx-dev-seed' },
            spans: [
              span({
                spanId: '00000000000000a1',
                name: 'POST /orders',
                kind: 2,
                from: 0,
                to: 240,
                attributes: [text('http.request.method', 'POST')],
                status: { code: 2, message: 'order failed' },
              }),
              span({
                spanId: '00000000000000a2',
                parentSpanId: '00000000000000a1',
                name: 'load cart',
                kind: 3,
                from: 8,
                to: 46,
                attributes: [text('db.system', 'sqlite')],
              }),
              span({
                spanId: '00000000000000a3',
                parentSpanId: '00000000000000a1',
                name: 'charge card',
                kind: 3,
                from: 52,
                to: 210,
                attributes: [text('peer.service', 'dshx-payments'), text('error.type', 'CardDeclined')],
                status: { code: 2, message: 'card declined' },
                exception: {
                  at: 205,
                  type: 'CardDeclined',
                  stacktrace: [
                    'CardDeclined: card declined',
                    '    at PaymentClient.charge (/srv/sample/src/payments/client.ts:42:11)',
                    '    at async chargeCard (/srv/sample/src/orders/checkout.ts:58:5)',
                    '    at async placeOrder (/srv/sample/src/orders/checkout.ts:21:3)',
                    '    at Layer.handle (/srv/sample/node_modules/express/lib/router/layer.js:95:5)',
                    '    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)',
                  ].join('\n'),
                },
              }),
            ],
          },
        ],
      },
      {
        resource: { attributes: [text('service.name', 'dshx-payments')] },
        scopeSpans: [
          {
            scope: { name: 'dshx-dev-seed' },
            spans: [
              span({ spanId: '00000000000000b1', parentSpanId: '00000000000000a3', name: 'authorize', kind: 2, from: 60, to: 190 }),
              span({ spanId: '00000000000000b2', parentSpanId: '00000000000000b1', name: 'risk score', kind: 1, from: 70, to: 120 }),
            ],
          },
        ],
      },
    ],
  }
}

const otlpSampleLogs = () => {
  const at = (offsetMs: number): string => ((BigInt(Date.now() - 60_000) + BigInt(offsetMs)) * 1_000_000n).toString()
  const record = (offsetMs: number, severityNumber: number, body: string, spanId: string | null, orderId: string) => ({
    timeUnixNano: at(offsetMs),
    severityNumber,
    body: { stringValue: body },
    attributes: [{ key: 'order.id', value: { stringValue: orderId } }],
    ...(spanId !== null && { traceId: OTLP_SAMPLE_TRACE_ID, spanId }),
  })
  return {
    resourceLogs: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'dshx-sample' } }] },
        scopeLogs: [
          {
            scope: { name: 'dshx-dev-seed' },
            logRecords: [
              record(2, 9, 'order received', '00000000000000a1', 'o-7'),
              record(40, 5, 'cart loaded with 3 items', '00000000000000a2', 'o-7'),
              record(205, 17, 'card declined by issuer', '00000000000000a3', 'o-7'),
              record(230, 13, 'order marked failed', '00000000000000a1', 'o-7'),
              record(900, 9, 'health check ok', null, 'none'),
            ],
          },
        ],
      },
    ],
  }
}

const otlpSampleMetrics = (offsetMs: number, requests: number) => {
  const timeNs = ((BigInt(Date.now()) + BigInt(offsetMs)) * 1_000_000n).toString()
  const route = (value: string) => [{ key: 'http.route', value: { stringValue: value } }]
  return {
    resourceMetrics: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'dshx-sample' } }] },
        scopeMetrics: [
          {
            scope: { name: 'dshx-dev-seed' },
            metrics: [
              {
                name: 'http.server.requests',
                description: 'Requests served',
                unit: '{request}',
                sum: {
                  aggregationTemporality: 2,
                  isMonotonic: true,
                  dataPoints: [
                    { attributes: route('/orders'), timeUnixNano: timeNs, asInt: String(requests) },
                    { attributes: route('/health'), timeUnixNano: timeNs, asInt: String(Math.round(requests / 3)) },
                  ],
                },
              },
              {
                name: 'process.cpu.utilization',
                unit: '1',
                gauge: { dataPoints: [{ attributes: [], timeUnixNano: timeNs, asDouble: 0.2 + (requests % 7) / 20 }] },
              },
            ],
          },
        ],
      },
    ],
  }
}

/**
 * A LoongSuite-shaped turn of the open thread (invoke_agent, react steps, chat attempts with GenAI token usage, an
 * execute_tool call with a nested dshx plugin span) plus a second turn whose first model attempt failed, every span
 * carrying that thread's dsh.session.id, so the thread's Traces tab has the data an agent telemetry exporter sends.
 */
const otlpSessionTurns = (sessionId: string) => {
  const hex = (bytes: number): string => randomBytes(bytes).toString('hex')
  const value = (input: string | number) =>
    typeof input === 'string' ? { stringValue: input } : Number.isInteger(input) ? { intValue: String(input) } : { doubleValue: input }
  const attributes = (record: Readonly<Record<string, string | number>>) => Object.entries(record).map(([key, entry]) => ({ key, value: value(entry) }))
  const turn = (input: { readonly turn: number; readonly startMsAgo: number; readonly failedAttempt: boolean }) => {
    const traceId = hex(16)
    const startNs = BigInt(Date.now() - input.startMsAgo) * 1_000_000n
    const at = (offsetMs: number): string => (startNs + BigInt(offsetMs) * 1_000_000n).toString()
    const ids = { root: hex(8), step1: hex(8), chat1: hex(8), tool: hex(8), step2: hex(8), chat2: hex(8), retry: hex(8) }
    const session = { 'dsh.session.id': sessionId, 'dsh.turn': input.turn }
    const agentSpan = (span: {
      readonly spanId: string
      readonly parentSpanId?: string
      readonly name: string
      readonly from: number
      readonly to: number
      readonly attributes: Readonly<Record<string, string | number>>
      readonly error?: string
    }) => ({
      traceId,
      spanId: span.spanId,
      ...(span.parentSpanId !== undefined && { parentSpanId: span.parentSpanId }),
      name: span.name,
      kind: span.name.startsWith('chat') ? 3 : 1,
      startTimeUnixNano: at(span.from),
      endTimeUnixNano: at(span.to),
      attributes: attributes({ ...session, ...span.attributes }),
      status: span.error === undefined ? { code: 0 } : { code: 2, message: span.error },
    })
    // List price the way agent telemetry stamps it (dshx.cost.usd), at $10 / $40 per million input / output tokens.
    const costOf = (usage: { readonly input: number; readonly output: number }): number => (usage.input * 10 + usage.output * 40) / 1_000_000
    const chat = (spanId: string, parentSpanId: string, from: number, to: number, usage: { readonly input: number; readonly output: number }) =>
      agentSpan({
        spanId,
        parentSpanId,
        name: 'chat fake-model',
        from,
        to,
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': 'fake',
          'gen_ai.request.model': 'fake-model',
          'gen_ai.usage.input_tokens': usage.input,
          'gen_ai.usage.output_tokens': usage.output,
          'gen_ai.usage.cache_read.input_tokens': Math.round(usage.input / 2),
          'dshx.cost.usd': costOf(usage),
          'dshx.cost.price_id': 'fake/fake-model',
        },
      })
    const spans = [
      agentSpan({
        spanId: ids.root,
        name: 'invoke_agent deepseek-harness',
        from: 0,
        to: 6_400,
        attributes: {
          'gen_ai.operation.name': 'invoke_agent',
          'gen_ai.usage.input_tokens': 2_480,
          'gen_ai.usage.output_tokens': 504,
          'dshx.cost.usd': costOf({ input: 1_840, output: 312 }) + costOf({ input: 640, output: 192 }),
        },
      }),
      agentSpan({ spanId: ids.step1, parentSpanId: ids.root, name: 'react step', from: 20, to: 4_300, attributes: { 'dsh.step': 1 } }),
      ...(input.failedAttempt
        ? [
            agentSpan({
              spanId: ids.retry,
              parentSpanId: ids.step1,
              name: 'chat fake-model',
              from: 30,
              to: 420,
              attributes: { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'fake-model', 'error.type': 'upstream_503' },
              error: 'HTTP 503 from the provider',
            }),
          ]
        : []),
      chat(ids.chat1, ids.step1, input.failedAttempt ? 450 : 30, 1_900, { input: 1_840, output: 312 }),
      agentSpan({
        spanId: ids.tool,
        parentSpanId: ids.step1,
        name: 'execute_tool bash',
        from: 1_950,
        to: 4_250,
        attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'bash', 'gen_ai.tool.call.id': hex(6) },
      }),
      agentSpan({ spanId: ids.step2, parentSpanId: ids.root, name: 'react step', from: 4_320, to: 6_380, attributes: { 'dsh.step': 2 } }),
      chat(ids.chat2, ids.step2, 4_330, 6_370, { input: 640, output: 192 }),
    ]
    const pluginSpan = {
      traceId,
      spanId: hex(8),
      parentSpanId: ids.tool,
      name: 'jujutsu/status',
      kind: 2,
      startTimeUnixNano: at(2_000),
      endTimeUnixNano: at(2_180),
      attributes: attributes({
        'dshx.api.id': 'jujutsu',
        'dshx.api.method': 'status',
        'dshx.api.caller': 'agent',
        'dshx.api.outcome': 'ok',
        'dsh.session.id': sessionId,
      }),
      status: { code: 0 },
    }
    return {
      traceId,
      toolSpanId: ids.tool,
      logTime: at(2_100),
      resourceSpans: [
        { resource: { attributes: attributes({ 'service.name': 'deepseek-harness' }) }, scopeSpans: [{ scope: { name: 'loongsuite-dsh' }, spans }] },
        { resource: { attributes: attributes({ 'service.name': 'dshfiles' }) }, scopeSpans: [{ scope: { name: '@dshfiles/dshx' }, spans: [pluginSpan] }] },
      ],
    }
  }
  const first = turn({ turn: 1, startMsAgo: 90_000, failedAttempt: false })
  const second = turn({ turn: 2, startMsAgo: 30_000, failedAttempt: true })
  return {
    traces: { resourceSpans: [...first.resourceSpans, ...second.resourceSpans] },
    logs: {
      resourceLogs: [
        {
          resource: { attributes: attributes({ 'service.name': 'dshfiles' }) },
          scopeLogs: [
            {
              scope: { name: '@dshfiles/jujutsu' },
              logRecords: [
                {
                  timeUnixNano: first.logTime,
                  severityNumber: 9,
                  body: { stringValue: 'jj status read the working copy' },
                  traceId: first.traceId,
                  spanId: first.toolSpanId,
                  attributes: [],
                },
                {
                  timeUnixNano: second.logTime,
                  severityNumber: 13,
                  body: { stringValue: 'provider answered 503, retrying' },
                  traceId: second.traceId,
                  attributes: attributes({ 'dsh.session.id': sessionId }),
                },
              ],
            },
          ],
        },
      ],
    },
  }
}

const postOtlp = async (input: {
  readonly endpoint: string
  readonly signal: 'traces' | 'logs'
  readonly body: unknown
  readonly timeoutMs: number
}): Promise<void> => {
  const response = await fetch(`${input.endpoint}/v1/${input.signal}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input.body),
    signal: AbortSignal.timeout(input.timeoutMs),
  })
  if (!response.ok)
    throw new ScratchError(
      'seed-otlp-rejected',
      `The traces receiver answered HTTP ${String(response.status)} to ${input.signal}.`,
      'Read the Traces panel status.',
    )
}

/**
 * Tag two synthetic agent turns with the open thread's session id and post them. The thread's own Traces facet names
 * both the Session id and the receiver endpoint; it opens from the thread header's More thread actions (the header has
 * no view tabs since productivity pass Q5) and is closed again, so the stage stays on that thread's Chat and the next
 * open reads the posted turns.
 */
const seedOtlpSessionTurns = async (state: ScratchState, page: Page, timeoutMs: number): Promise<void> => {
  if (!state.bundles.includes('@dshfiles/traces'))
    throw new ScratchError(
      'seed-needs-plugin',
      'Seed otlp-session-turns needs @dshfiles/traces.',
      'Run "dshx dev down" then "dshx dev up --plugin @dshfiles/traces ...".',
    )
  try {
    await page.getByRole('button', { name: 'More thread actions', exact: true }).filter({ visible: true }).first().click({ timeout: timeoutMs })
    await page.getByRole('menuitem', { name: 'Open Traces', exact: true }).click({ timeout: timeoutMs })
  } catch {
    throw new ScratchError(
      'seed-needs-thread',
      'Seed otlp-session-turns needs an open thread with a conversation.',
      'List a thread seed before it, e.g. "seed tool-call-thread" (needs @dshfiles/ai-accounts).',
    )
  }
  const view = page.getByTestId('traces-session-view')
  await page.waitForFunction(() => document.querySelector('[data-testid="traces-session-view"]')?.hasAttribute('data-receiver-endpoint') === true, undefined, {
    timeout: timeoutMs,
  })
  const sessionId = await view.getAttribute('data-session-id')
  const endpoint = await view.getAttribute('data-receiver-endpoint')
  if (sessionId === null || endpoint === null)
    throw new ScratchError(
      'seed-receiver-not-listening',
      'The thread Traces tab names no Session or receiver.',
      'Open the Traces panel for the receiver state.',
    )
  const payload = otlpSessionTurns(sessionId)
  await postOtlp({ endpoint, signal: 'traces', body: payload.traces, timeoutMs })
  await postOtlp({ endpoint, signal: 'logs', body: payload.logs, timeoutMs })
  // Best effort: an open facet keeps its first (empty) summary until it remounts.
  await page
    .getByRole('button', { name: 'Close Traces', exact: true })
    .filter({ visible: true })
    .first()
    .click({ timeout: 2_000 })
    .catch(() => undefined)
}

/** Open the Traces panel and read the endpoint its receiver badge shows; a scratch binds a free port. */
const tracesReceiverEndpoint = async (input: {
  readonly state: ScratchState
  readonly page: Page
  readonly timeoutMs: number
  readonly seed: ReachSeed
}): Promise<string> => {
  const { page, timeoutMs } = input
  if (!input.state.bundles.includes('@dshfiles/traces')) {
    throw new ScratchError(
      'seed-needs-plugin',
      `Seed ${input.seed} needs @dshfiles/traces.`,
      'Run "dshx dev down" then "dshx dev up --plugin @dshfiles/traces ...".',
    )
  }
  // The fixed rail first; otherwise the view is offered as `Traces: Explorer` (native sidebar, Workbench) or `Traces` in a shortened navigation.
  if (!(await openThroughRail(page, timeoutMs, { destination: 'Observe', section: 'Traces' })))
    await page
      .getByRole('button', { name: /^Traces(?::|$)/u })
      .first()
      .click({ timeout: timeoutMs })
  // The header names the receiver only when it fails; its state and endpoint ride on the store summary.
  const summary = page.getByTestId('traces-store-summary')
  await summary.waitFor({ state: 'visible', timeout: timeoutMs })
  await page.waitForFunction(
    () => document.querySelector('[data-testid="traces-store-summary"]')?.getAttribute('data-receiver-state') !== 'starting',
    undefined,
    {
      timeout: timeoutMs,
    },
  )
  const state = await summary.getAttribute('data-receiver-state')
  const endpoint = state === 'listening' ? await summary.getAttribute('data-endpoint') : null
  if (endpoint === null) {
    throw new ScratchError(
      'seed-receiver-not-listening',
      `The traces receiver is not listening (${state ?? 'unknown state'}).`,
      'Open the Traces panel for its message; a scratch binds a free port, so a failure here is a receiver bug.',
    )
  }
  return endpoint
}

/** Post the sample export, its logs and a few metric exports to the receiver the Traces panel reports, so every tab has real data. */
const seedOtlpSampleTrace = async (state: ScratchState, page: Page, timeoutMs: number): Promise<void> => {
  const endpoint = await tracesReceiverEndpoint({ state, page, timeoutMs, seed: 'otlp-sample-trace' })
  await postOtlp({ endpoint, signal: 'traces', body: otlpSampleExport(), timeoutMs })
  await postOtlp({ endpoint, signal: 'logs', body: otlpSampleLogs(), timeoutMs })
  for (const [offsetMs, requests] of [
    [-50_000, 120],
    [-35_000, 180],
    [-20_000, 205],
    [-5_000, 290],
  ] as const) {
    const metrics = await fetch(`${endpoint}/v1/metrics`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(otlpSampleMetrics(offsetMs, requests)),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!metrics.ok)
      throw new ScratchError('seed-otlp-rejected', `The traces receiver answered HTTP ${String(metrics.status)} to metrics.`, 'Read the Traces panel status.')
  }
}

/** Open one danger confirm and one sticky toast through the page's Dialogs and Toasts providers, as another plugin's call does. */
const seedAppDialogSample = async (page: Page, timeoutMs: number): Promise<void> => {
  await page.waitForFunction(
    () => ['dshx.dialogs', 'dshx.toasts'].every(id => globalThis.__dshxBrokerV1?.contracts.get(id)?.live.status === 'active'),
    undefined,
    { timeout: timeoutMs },
  )
  await page.evaluate(() => {
    const toastsLive = globalThis.__dshxBrokerV1?.contracts.get('dshx.toasts')?.live
    const dialogsLive = globalThis.__dshxBrokerV1?.contracts.get('dshx.dialogs')?.live
    if (toastsLive?.status !== 'active' || dialogsLive?.status !== 'active') throw new Error('dshx.dialogs and dshx.toasts are not provided')
    // SAFETY: the broker stores contract values untyped; `dshx.toasts` is only ever provided with a ToastsService.
    const toasts = toastsLive.value as ToastsService
    // SAFETY: likewise, `dshx.dialogs` is only ever provided with a DialogsService.
    const dialogs = dialogsLive.value as DialogsService
    toasts.show({ title: 'Draft saved', description: 'Old draft moved to the archive.', tone: 'success', duration: 0 })
    void dialogs.confirm({ title: 'Delete Old draft?', description: 'This removes the draft and its attachments.', confirm: 'Delete', danger: true })
  })
}

/** Apply one seed: the checkout file it changed and the process it started, if any. */
const applySeed = async (input: {
  readonly state: ScratchState
  readonly seed: ReachSeed
  readonly page: Page
  readonly timeoutMs: number
}): Promise<{ readonly changedFile?: string; readonly fakeProvider?: NonNullable<ScratchState['fakeProvider']> }> => {
  if (input.seed === 'pending-restart') return { changedFile: await seedPendingRestart(input.state) }
  if (input.seed === 'shared-workspaces') {
    await seedSharedWorkspaces(input.state)
    return {}
  }
  if (input.seed === 'fake-secret-cli') {
    await seedFakeSecretCli(input.state)
    return {}
  }
  if (input.seed === 'backlog-jev-enabled') {
    await seedBacklogJevReadyForSetup(input.state, input.page, input.timeoutMs)
    return {}
  }
  if (input.seed === 'multi-host-hosts') {
    await seedMultiHostHosts(input.state)
    return {}
  }
  if (input.seed === 'otlp-sample-trace') {
    await seedOtlpSampleTrace(input.state, input.page, input.timeoutMs)
    return {}
  }
  if (input.seed === 'otlp-session-turns') {
    await seedOtlpSessionTurns(input.state, input.page, input.timeoutMs)
    return {}
  }
  if (input.seed === 'app-dialog-sample') {
    await seedAppDialogSample(input.page, input.timeoutMs)
    return {}
  }
  if (input.seed === 'quota-blocked-thread') return { fakeProvider: await seedQuotaBlockedThread(input.state, input.page, input.timeoutMs) }
  if (input.seed === 'credential-recovery') return { fakeProvider: await seedCredentialRecovery(input.state, input.page, input.timeoutMs) }
  if (input.seed === 'tool-call-thread') return { fakeProvider: await seedToolCallThread(input.state, input.page, input.timeoutMs) }
  if (input.seed === 'queue-preview-thread') return { fakeProvider: await seedQueuePreviewThread(input.state, input.page, input.timeoutMs) }
  if (input.seed === 'jev-setup-chat-thread') return { fakeProvider: await seedJevSetupChatThread(input.state, input.page, input.timeoutMs) }
  if (input.seed === 'chat-reference-thread') return { fakeProvider: await seedChatReferenceThread(input.state, input.page, input.timeoutMs) }
  await seedRebaseReadyThread(input.state, input.page, input.timeoutMs)
  return {}
}

export class ScratchSeedRuntime {
  static readonly sampleProject = seedSampleProject
  static readonly seedSharedWorkspaces = seedSharedWorkspaces
  static readonly restorePendingRestart = restorePendingRestart
  static readonly installFakeSecretCli = installFakeSecretCli
  static readonly openAIAccountsPanel = openAIAccountsPanel
  static readonly openSeedThreadComposer = openSeedThreadComposer
  static readonly prepareFakeProviderComposer = prepareFakeProviderComposer
  static readonly sendFakeProviderTurn = sendFakeProviderTurn
  static readonly waitForToolCallResult = waitForToolCallResult
  static readonly chooseFakeProviderModel = chooseFakeProviderModel
  static readonly setFakeProviderRouteSlug = setFakeProviderRouteSlug
  static readonly seedBacklogJevEnabled = seedBacklogJevEnabled
  static readonly applySeed = applySeed
  static readonly startFakeProvider = startFakeProvider
}
