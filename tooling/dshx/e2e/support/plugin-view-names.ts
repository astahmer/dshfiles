import { ThreadListFilter } from './thread-list-filter.js'
import type { Locator, Page } from '@playwright/test'

/** Fixture vocabulary only: selectors require the exact qualified UI name, never a legacy fallback. */
const reusableViewNames = new Map([
  ['Current conversation', 'Rich Composer: Current conversation'],
  ['Threads', 'Threads'],
  ['Navigation', 'Navigation'],
  ['Sidebar status', 'Quota'],
  // Shared Workbench fixtures include native/unlabeled footer actions, so this aggregate has mixed owners.
  ['Sidebar actions', 'Sidebar controls'],
  ['Backlog', 'Backlog'],
  ['Editor', 'Files'],
  ['Jujutsu', 'History'],
  // The Workspaces page was titled Land; journeys written before the rename still open it by that fixture name.
  ['Land', 'Workspaces'],
  // The page's former name; journeys written before the rename still open it by this fixture name.
  ['Revision graph', 'History'],
  ['Scratchpad', 'Workbench: Scratchpad'],
  ['Ticker', 'Workbench: Ticker'],
  ['Plugins', 'Plugin Manager: Plugins'],
  ['Schedules', 'Schedule: Schedules'],
])

export const reusableViewName = (fixtureName: string): string => reusableViewNames.get(fixtureName) ?? fixtureName

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/** "Usage: Analytics" → "Analytics"; mirrors the workbench's tab-title fallback. */
const withoutPluginPrefix = (label: string): string => {
  const index = label.indexOf(': ')
  return index > 0 && index < label.length - 2 ? label.slice(index + 2) : label
}

/**
 * Every name a view's tab or pane may carry (docs/ade-ux Phase 3b): tab titles drop the "Plugin: View" prefix and use
 * the rail section label when main-tabs supplies it, while compositions without it keep the navigation label minus its
 * prefix. Matches the qualified name too, for pane registrations that keep their own title.
 */
export const viewNames = (fixtureName: string): readonly string[] => {
  const qualified = reusableViewName(fixtureName)
  const sections = (alternatives.get(qualified) ?? []).map(location => location.section)
  const section = railLocations.get(qualified)?.section
  return [...new Set([qualified, withoutPluginPrefix(qualified), ...(section === undefined ? [] : [section]), ...sections])]
}

/** An exact-name pattern for a view, optionally inside an accessible name such as `Close <view>`. */
export const viewNamePattern = (fixtureName: string, before = '', after = ''): RegExp =>
  new RegExp(`^${escapeRegExp(before)}(?:${viewNames(fixtureName).map(escapeRegExp).join('|')})${escapeRegExp(after)}$`, 'u')

/** Core-owned navigation metadata stays original outside Workbench; the owned Navigation seat qualifies it. */
const globalPanelName = (fixtureName: string): string =>
  fixtureName === 'Plugins' || fixtureName === 'Schedules' ? fixtureName : reusableViewName(fixtureName)

export const globalPanelLink = (page: Page, fixtureName: string): Locator =>
  page
    .locator('[data-sidebar-workbench-source="dshfiles-thread-sidebar.workbench-navigation"]')
    .getByRole('navigation', { name: 'Navigation', exact: true })
    .getByRole('button', { name: reusableViewName(fixtureName), exact: true })
    .or(page.getByRole('navigation', { name: 'Global panels', exact: true }).getByRole('button', { name: globalPanelName(fixtureName), exact: true }))
    .or(page.getByRole('navigation', { name: 'Sidebar navigation', exact: true }).getByRole('button', { name: reusableViewName(fixtureName), exact: true }))
    .first()

const moreDestinationsButton = (page: Page): Locator =>
  page
    .locator('[data-sidebar-workbench-source="dshfiles-thread-sidebar.workbench-navigation"]')
    .getByRole('navigation', { name: 'Navigation', exact: true })
    .or(page.getByRole('navigation', { name: 'Sidebar navigation', exact: true }))
    .getByRole('button', { name: 'More sidebar destinations', exact: true })
    .first()

/**
 * Where each former left-nav page lives in the thread sidebar's fixed rail (docs/ade-ux Phase 3a): destination tab,
 * then section. Mirrors KNOWN_SECTIONS in @dshfiles/thread-sidebar/destinations; the sidebar's own test pins those.
 */
const railLocations = new Map<string, { readonly destination: string; readonly section: string }>([
  ['Thread Sidebar: Board', { destination: 'Threads', section: 'Board' }],
  ['Inbox', { destination: 'Inbox', section: 'Inbox' }],
  ['JJ Integration: Thread integration', { destination: 'Land', section: 'Workspaces' }],
  ['pulls.review: Reviews', { destination: 'Land', section: 'Review' }],
  ['Jujutsu: Revision graph', { destination: 'Land', section: 'History' }],
  ['Jujutsu: Source Control', { destination: 'Land', section: 'Source control' }],
  ['Backlog: Items', { destination: 'Work', section: 'Backlog' }],
  ['Schedule: Schedules', { destination: 'Work', section: 'Schedules' }],
  ['Agents: Directory', { destination: 'Agents', section: 'Directory' }],
  ['Agent Communication: Messages', { destination: 'Agents', section: 'Messages' }],
  ['Agent Toolkit: Capabilities', { destination: 'Agents', section: 'Agent toolkit' }],
  ['Usage: Analytics', { destination: 'Observe', section: 'Usage' }],
  ['Activity Timeline: Activity', { destination: 'Observe', section: 'Activity' }],
  ['Traces: Explorer', { destination: 'Observe', section: 'Traces' }],
  ['Multi-host: Hosts', { destination: 'Observe', section: 'Hosts' }],
  ['Memory: Browser', { destination: 'Knowledge', section: 'Memory' }],
  ['Resource Packs: Resources', { destination: 'Knowledge', section: 'Resources' }],
  ['Component gallery', { destination: 'Settings', section: 'Component gallery' }],
  ['Whiteboard', { destination: 'Knowledge', section: 'Whiteboard' }],
  ['Agent CLI threads', { destination: 'Knowledge', section: 'Agent CLI threads' }],
  ['AI Accounts: Accounts', { destination: 'Settings', section: 'AI accounts' }],
  ['MCP Servers: Servers', { destination: 'Settings', section: 'MCP servers' }],
  ['Secret Catalog: Secrets', { destination: 'Settings', section: 'Secrets' }],
  ['Plugin Manager: Plugins', { destination: 'Settings', section: 'Plugins' }],
  // Shortened navigation labels some pages registered on main before the rail.
  ['Agents', { destination: 'Agents', section: 'Directory' }],
  ['Messages', { destination: 'Agents', section: 'Messages' }],
  ['Memory', { destination: 'Knowledge', section: 'Memory' }],
  ['Secrets', { destination: 'Settings', section: 'Secrets' }],
  // Plain labels the page-kit migration (docs/ade-ux Phase 1b) gave these pages.
  ['Review', { destination: 'Land', section: 'Review' }],
  ['Backlog', { destination: 'Work', section: 'Backlog' }],
  ['Workspaces', { destination: 'Land', section: 'Workspaces' }],
  ['History', { destination: 'Land', section: 'History' }],
  ['Source control', { destination: 'Land', section: 'Source control' }],
  ['Board', { destination: 'Threads', section: 'Board' }],
  ['Usage', { destination: 'Observe', section: 'Usage' }],
  ['Hosts', { destination: 'Observe', section: 'Hosts' }],
  ['Resources', { destination: 'Knowledge', section: 'Resources' }],
])

/**
 * Pages merged into another page in Phase 5 (docs/ade-ux §6): Usage took Quota history and forecast as views of its
 * Quota tab; Processes took RAM as a tab. Each lists where the page is when the merged page's owner runs, then where it
 * stays without it (compositions that leave usage or background-jobs out keep the standalone page).
 */
interface RailLocation {
  readonly destination: string
  readonly section: string
  /** A Page tab of the section's page. */
  readonly tab?: string
  /** A segmented view inside that tab. */
  readonly view?: string
}

const alternatives = new Map<string, readonly RailLocation[]>([
  [
    'AI Accounts: Usage history',
    [
      { destination: 'Observe', section: 'Usage', tab: 'Quota', view: 'History' },
      { destination: 'Observe', section: 'Quota history' },
    ],
  ],
  [
    'AI Accounts: Quota forecast',
    [
      { destination: 'Observe', section: 'Usage', tab: 'Quota', view: 'Forecast' },
      { destination: 'Observe', section: 'Quota forecast' },
    ],
  ],
  ['Background Jobs: Jobs', [{ destination: 'Observe', section: 'Processes', tab: 'Jobs' }]],
  [
    'Worktree Memory: RAM',
    [
      { destination: 'Observe', section: 'Processes', tab: 'RAM' },
      { destination: 'Observe', section: 'RAM' },
    ],
  ],
])

const destinationTabs = (page: Page): Locator => page.getByRole('tablist', { name: 'Destinations', exact: true })

const sectionButton = (page: Page, location: RailLocation): Locator =>
  page.getByRole('navigation', { name: `${location.destination} pages`, exact: true }).getByRole('button', { name: location.section, exact: true })

/**
 * Show a destination's list from its rail tab. Settings opens its page with that click and a one-page destination opens
 * its page, and then the column folds to the rail while the page shows (round five B1, B2). Settings' own rail item
 * opens its list again; a folded one-page destination already shows the page it lists. Resolves false in that case.
 */
const showDestinationList = async (page: Page, destination: string): Promise<boolean> => {
  const tab = destinationTabs(page).getByRole('tab', { name: destination, exact: true })
  // A column that folds or opens moves between the frame's columns for one frame and animates its width: a click in
  // that window is lost, so wait until the frame settles.
  const settled = async (): Promise<void> => page.locator('[data-animating]').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => undefined)
  const folded = page.locator('nav[data-stage-folded]')
  const wasFolded = await folded.isVisible()
  await tab.click()
  if (wasFolded) {
    // Leaving a folded destination opens the column again.
    await folded.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => undefined)
    await settled()
  }
  await folded.waitFor({ state: 'visible', timeout: 1_500 }).catch(() => undefined)
  if (!(await folded.isVisible())) return true
  await settled()
  if (destination !== 'Settings') return false
  await tab.click()
  await folded.waitFor({ state: 'detached' })
  await settled()
  return true
}

/** Open a merged page's location: the first candidate whose section is listed, then its tab and view when present. */
const openAlternative = async (page: Page, candidates: readonly RailLocation[]): Promise<void> => {
  const first = candidates[0]
  if (first === undefined) return
  if (!(await showDestinationList(page, first.destination))) return
  const any = candidates.map(candidate => sectionButton(page, candidate)).reduce((left, right) => left.or(right))
  await any.first().waitFor({ state: 'visible' })
  for (const candidate of candidates) {
    const button = sectionButton(page, candidate)
    if (!(await button.isVisible())) continue
    await button.click()
    if (candidate.tab !== undefined) {
      const tab = page.getByRole('tab', { name: candidate.tab, exact: true })
      // Processes shows tabs only when another plugin adds one; a lone Jobs page has none.
      if (
        await tab
          .first()
          .isVisible()
          .catch(() => false)
      )
        await tab.first().click()
    }
    if (candidate.view !== undefined) await page.getByRole('radio', { name: candidate.view, exact: true }).click()
    return
  }
}

/**
 * Where a former left-nav page starts: its rail destination tab in the fixed layout, else its docked or native link.
 * Use it to assert navigation is available without opening the page.
 */
export const globalPanelEntryPoint = (page: Page, fixtureName: string): Locator => {
  const merged = alternatives.get(reusableViewName(fixtureName))?.[0]
  const rail = merged ?? railLocations.get(reusableViewName(fixtureName))
  const link = globalPanelLink(page, fixtureName)
  return rail === undefined ? link : destinationTabs(page).getByRole('tab', { name: rail.destination, exact: true }).or(link).first()
}

/**
 * The entry that names one page, with its glyph (and any badge the glyph draws): the rail section once its destination
 * is shown, else the docked or native link.
 */
export const globalPanelEntry = (page: Page, fixtureName: string): Locator => {
  const merged = alternatives.get(reusableViewName(fixtureName))
  const link = globalPanelLink(page, fixtureName)
  if (merged !== undefined)
    return merged
      .map(candidate => sectionButton(page, candidate))
      .reduce((left, right) => left.or(right))
      .or(link)
      .first()
  const rail = railLocations.get(reusableViewName(fixtureName))
  if (rail === undefined) return link
  return page
    .getByRole('navigation', { name: `${rail.destination} pages`, exact: true })
    .getByRole('button', { name: rail.section, exact: true })
    .or(link)
    .first()
}

/** Whether openGlobalPanel can reach this page right now (rail or link), without opening it. */
export const canOpenGlobalPanel = async (page: Page, fixtureName: string): Promise<boolean> =>
  ((railLocations.has(reusableViewName(fixtureName)) || alternatives.has(reusableViewName(fixtureName))) && (await destinationTabs(page).isVisible())) ||
  (await globalPanelLink(page, fixtureName).isVisible())

/**
 * Opens a sidebar destination as a user would: through the rail when the fixed layout shows it, else its icon when
 * the docked row shows it, otherwise the ⋮ menu, which is the only way to reach a destination the `menu` overflow mode
 * moved out of the row.
 */
export const openGlobalPanel = async (page: Page, fixtureName: string): Promise<void> => {
  const merged = alternatives.get(reusableViewName(fixtureName))
  if (merged !== undefined && (await destinationTabs(page).isVisible())) {
    await openAlternative(page, merged)
    return
  }
  const rail = railLocations.get(reusableViewName(fixtureName))
  if (rail !== undefined && (await destinationTabs(page).isVisible())) {
    if (!(await showDestinationList(page, rail.destination))) return
    // The Threads pages (Board) are items of the thread list's Filter menu since productivity pass Q5 (T5.3).
    if (rail.destination === 'Threads') {
      await ThreadListFilter.clickItem(page, page.getByRole('region', { name: 'Threads', exact: true }), rail.section)
      return
    }
    await page
      .getByRole('navigation', { name: `${rail.destination} pages`, exact: true })
      .getByRole('button', { name: rail.section, exact: true })
      .click()
    return
  }
  const link = globalPanelLink(page, fixtureName)
  const more = moreDestinationsButton(page)
  await link.or(more).first().waitFor({ state: 'visible' })
  if (await link.isVisible()) {
    await link.click()
    return
  }
  await more.click()
  await page
    .getByRole('dialog')
    .filter({ has: page.getByPlaceholder('Filter destinations…') })
    .getByRole('option', { name: reusableViewName(fixtureName), exact: true })
    .click()
}
