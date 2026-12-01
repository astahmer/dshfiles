import { decodeJson, jsonValueSchema } from '@dshfiles/dshx/json'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import assert from 'node:assert/strict'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { test, vi } from 'vitest'
import {
  SidebarOrganization,
  type AutoSettleContext,
  DEFAULT_PREFERENCES,
  DEFAULT_THREAD_ROW_ACTION_ORDER,
  SIDEBAR_SECTIONS,
  THREAD_ROW_ACTIONS,
  type SidebarPreferences,
  type SidebarSection,
} from './organization.js'
import { SidebarPreferencesModel, PREFERENCES_STORAGE_KEY, storedPreferences } from './preferences.js'

interface SessionFixture extends Partial<Omit<SessionSummary, 'id' | 'parentId'>> {
  id: string
  parentId?: string
}

const sessionSummary = ({ id, parentId, ...overrides }: SessionFixture): SessionSummary => {
  const summary: SessionSummary = { displayTitle: id, running: false, retainedBy: {}, blank: false, updatedAt: 0, ...overrides, id: SessionId(id) }
  return parentId === undefined ? summary : { ...summary, parentId: SessionId(parentId) }
}

const workspaceView = (input: { id: string; path: string; sessionIds?: readonly string[] }): WorkspaceView => ({
  workspaceId: WorkspaceId(input.id),
  path: input.path,
  title: input.id,
  sessionIds: (input.sessionIds ?? []).map(sessionId => SessionId(sessionId)),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

class MemoryStorage implements Storage {
  readonly #values = new Map<string, string>()

  get length(): number {
    return this.#values.size
  }

  clear = (): void => this.#values.clear()

  getItem = (key: string): string | null => this.#values.get(key) ?? null

  key = (index: number): string | null => [...this.#values.keys()][index] ?? null

  removeItem = (key: string): void => {
    this.#values.delete(key)
  }

  setItem = (key: string, value: string): void => {
    this.#values.set(key, value)
  }
}

const now = 10_000_000
const preferences: SidebarPreferences = { ...DEFAULT_PREFERENCES, autoSettleEnabled: true }
const idSets = {
  archivedSessionIds: new Set<string>(),
  pinnedSessionIds: new Set<string>(),
  settledSessionIds: new Set<string>(),
}

test('archived and settled start folded and the working sections start open', () => {
  // Archived and settled are storage rather than places to work, so they open folded; every
  // other section holds threads a user comes here to act on.
  assert.deepEqual(DEFAULT_PREFERENCES.collapsedSections, ['archived', 'settled'])
  const workingSections = (['pinned', 'active', 'parked', 'inactive'] as const).filter(section => DEFAULT_PREFERENCES.collapsedSections.includes(section))
  assert.deepEqual(workingSections, [])
})

test('settled renders right before archived in the local status sections', () => {
  assert.deepEqual(SIDEBAR_SECTIONS, ['pinned', 'active', 'parked', 'inactive', 'settled', 'archived'])
})

test('a saved section order keeps its sequence and appends the sections it misses', () => {
  assert.deepEqual(SidebarOrganization.orderSections(['archived', 'pinned']), ['archived', 'pinned', 'active', 'parked', 'inactive', 'settled', 'remote'])
  assert.deepEqual(SidebarOrganization.orderSections(['pinned', 'pinned', 'nope']), ['pinned', 'active', 'parked', 'inactive', 'settled', 'archived', 'remote'])
})

test('reordering the sections on screen leaves an unrendered section in its saved slot', () => {
  assert.deepEqual(
    SidebarOrganization.reorderSections({
      savedOrder: ['pinned', 'active', 'parked', 'inactive', 'settled', 'archived'],
      shownSections: ['pinned', 'active', 'settled', 'archived'],
      fromShownIndex: 2,
      toShownIndex: 0,
    }),
    ['settled', 'pinned', 'parked', 'inactive', 'active', 'archived', 'remote'],
  )
})

test('remote can move between local sections and keeps hidden sections in their saved slots', () => {
  assert.deepEqual(
    SidebarOrganization.reorderSections({
      savedOrder: ['pinned', 'active', 'parked', 'inactive', 'settled', 'archived', 'remote'],
      shownSections: ['active', 'archived', 'remote'],
      fromShownIndex: 2,
      toShownIndex: 0,
    }),
    ['pinned', 'remote', 'parked', 'inactive', 'settled', 'active', 'archived'],
  )
})

test('every default collapsed section is one the sidebar can actually render', () => {
  const known = new Set<SidebarSection>(SIDEBAR_SECTIONS)
  for (const section of DEFAULT_PREFERENCES.collapsedSections) assert.ok(known.has(section), `unknown section ${section}`)
})

test('subagent attention is opt-in and recognizes durable child links or origin', () => {
  assert.equal(DEFAULT_PREFERENCES.includeSubagentAttention, false)
  assert.equal(SidebarOrganization.isAttentionSessionIncluded(sessionSummary({ id: 'parent' }), false), true)
  assert.equal(SidebarOrganization.isAttentionSessionIncluded(sessionSummary({ id: 'child', parentId: 'parent' }), false), false)
  assert.equal(SidebarOrganization.isAttentionSessionIncluded(sessionSummary({ id: 'origin-child', origin: 'subagent' }), false), false)
  assert.equal(SidebarOrganization.isAttentionSessionIncluded(sessionSummary({ id: 'child', parentId: 'parent' }), true), true)
})

test('recent threads stay active until idle threshold; running and organization state keep priority', () => {
  const parkedIds = new Set(['parked'])
  const settledIds = new Set(['settled'])
  const classify = (
    session: SessionSummary,
    overrides: { archived?: ReadonlySet<string>; pinned?: ReadonlySet<string>; parked?: ReadonlySet<string>; settled?: ReadonlySet<string> } = {},
  ) =>
    SidebarOrganization.sectionForSession({
      session,
      archivedSessionIds: overrides.archived ?? idSets.archivedSessionIds,
      pinnedSessionIds: overrides.pinned ?? idSets.pinnedSessionIds,
      parkedSessionIds: overrides.parked ?? parkedIds,
      settledSessionIds: overrides.settled ?? settledIds,
      now,
      idleMinutes: 120,
    })

  assert.equal(classify(sessionSummary({ id: 'recent', updatedAt: now - 119 * 60_000 })), 'active')
  assert.equal(classify(sessionSummary({ id: 'inactive', updatedAt: now - 120 * 60_000 })), 'inactive')
  assert.equal(classify(sessionSummary({ id: 'running', running: true, updatedAt: now - 240 * 60_000 })), 'active')
  assert.equal(classify(sessionSummary({ id: 'pinned', updatedAt: now }), { pinned: new Set(['pinned']) }), 'pinned')
  assert.equal(classify(sessionSummary({ id: 'parked', updatedAt: now })), 'parked')
  assert.equal(classify(sessionSummary({ id: 'archived', updatedAt: now }), { archived: new Set(['archived']) }), 'archived')
  assert.equal(classify(sessionSummary({ id: 'settled', updatedAt: now })), 'settled')
  assert.equal(classify(sessionSummary({ id: 'settled-running', running: true, updatedAt: now })), 'active')
  assert.equal(classify(sessionSummary({ id: 'settled-pinned', updatedAt: now }), { pinned: new Set(['settled-pinned']) }), 'pinned')
  assert.equal(classify(sessionSummary({ id: 'parked-beats-settled', updatedAt: now }), { parked: new Set(['parked-beats-settled']) }), 'parked')
})

test('dropping a row into a section plans exactly the statuses that section means', () => {
  const plan = (section: SidebarSection) => SidebarOrganization.sectionDropPlan(section)
  assert.deepEqual(plan('pinned'), {
    archive: false,
    unarchive: true,
    pin: true,
    unpin: false,
    park: false,
    unpark: true,
    settle: false,
    unsettle: true,
    idleOverride: null,
  })
  assert.deepEqual(plan('parked'), {
    archive: false,
    unarchive: true,
    pin: false,
    unpin: true,
    park: true,
    unpark: false,
    settle: false,
    unsettle: true,
    idleOverride: null,
  })
  assert.deepEqual(plan('settled'), {
    archive: false,
    unarchive: true,
    pin: false,
    unpin: true,
    park: false,
    unpark: true,
    settle: true,
    unsettle: false,
    idleOverride: null,
  })
  // Archiving outranks every other status, so restoring a thread should bring back where it was.
  assert.deepEqual(plan('archived'), {
    archive: true,
    unarchive: false,
    pin: false,
    unpin: false,
    park: false,
    unpark: false,
    settle: false,
    unsettle: false,
    idleOverride: null,
  })
  assert.equal(plan('active').idleOverride, 'active')
  assert.equal(plan('inactive').idleOverride, 'inactive')
  for (const section of ['active', 'inactive'] as const) {
    assert.equal(plan(section).pin, false)
    assert.equal(plan(section).park, false)
    assert.equal(plan(section).settle, false)
    assert.equal(plan(section).unarchive, true)
  }
})

test('a remote row reaches the sections whose drop plan writes no pin', () => {
  // Pinned is a Host verb on the runtime owning the Session, and a remote row never unpins; archive runs there too.
  assert.deepEqual(SidebarOrganization.remoteDropSections, ['active', 'parked', 'inactive', 'settled', 'archived'])
  assert.equal(SidebarOrganization.remoteSectionDropPlan('pinned'), null)
  assert.deepEqual(SidebarOrganization.remoteSectionDropPlan('archived'), {
    archive: true,
    unarchive: false,
    pin: false,
    unpin: false,
    park: false,
    unpark: false,
    settle: false,
    unsettle: false,
    idleOverride: null,
  })
  assert.deepEqual(SidebarOrganization.remoteSectionDropPlan('settled'), {
    archive: false,
    unarchive: true,
    pin: false,
    unpin: false,
    park: false,
    unpark: true,
    settle: true,
    unsettle: false,
    idleOverride: null,
  })
  assert.deepEqual(SidebarOrganization.remoteSectionDropPlan('active'), {
    archive: false,
    unarchive: true,
    pin: false,
    unpin: false,
    park: false,
    unpark: true,
    settle: false,
    unsettle: true,
    idleOverride: 'active',
  })
})

test('a dropped Active or Inactive override outranks idleness only until the thread changes', () => {
  const classify = (session: SessionSummary, idleSectionOverrides?: SidebarPreferences['idleSectionOverrides']) =>
    SidebarOrganization.sectionForSession({
      session,
      archivedSessionIds: idSets.archivedSessionIds,
      pinnedSessionIds: idSets.pinnedSessionIds,
      parkedSessionIds: new Set<string>(),
      settledSessionIds: new Set<string>(),
      idleSectionOverrides,
      now,
      idleMinutes: 120,
    })
  const idle = sessionSummary({ id: 'idle', updatedAt: now - 240 * 60_000 })
  const droppedActive = { idle: { section: 'active', at: now } } as const
  const droppedInactive = { idle: { section: 'inactive', at: now } } as const
  assert.equal(classify(idle, droppedActive), 'active')
  assert.equal(classify(idle, droppedInactive), 'inactive')
  // A turn bumps updatedAt past the drop, so the thread lands in the section its new activity means.
  assert.equal(classify({ ...idle, updatedAt: now + 1 }, droppedActive), 'active')
  assert.equal(classify(sessionSummary({ id: 'idle', updatedAt: now }), droppedInactive), 'inactive')
})

test('next idle transition ignores running sessions and returns earliest future boundary', () => {
  assert.equal(
    SidebarOrganization.nextIdleTransitionAt(
      [
        { running: false, updatedAt: now - 60 * 60_000 },
        { running: true, updatedAt: now + 60_000 },
        { running: false, updatedAt: now - 180 * 60_000 },
      ],
      now,
      120,
    ),
    now + 60 * 60_000,
  )
  assert.equal(SidebarOrganization.nextIdleTransitionAt([{ running: false, updatedAt: now - 120 * 60_000 }], now, 120), null)
})

test('auto settle requires an old, idle, nonblank, unpinned, unparked, unsettled, included session', () => {
  const candidate: AutoSettleContext = {
    session: sessionSummary({ id: 'idle', updatedAt: now - 120 * 60_000 }),
    workspaceId: 'project-a',
    now,
    preferences,
    ...idSets,
  }
  assert.equal(SidebarOrganization.isAutoSettleCandidate(candidate), true)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, session: { ...candidate.session, running: true } }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, session: { ...candidate.session, blank: true } }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, session: { ...candidate.session, updatedAt: now - 1 } }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, session: { ...candidate.session, updatedAt: now + 1 } }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, pinnedSessionIds: new Set(['idle']) }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, archivedSessionIds: new Set(['idle']) }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, settledSessionIds: new Set(['idle']) }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, preferences: { ...preferences, parkedSessionIds: ['idle'] } }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, preferences: { ...preferences, excludedSessionIds: ['idle'] } }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, preferences: { ...preferences, excludedWorkspaceIds: ['project-a'] } }), false)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...candidate, preferences: { ...preferences, autoSettleEnabled: false } }), false)
})

test('per-thread auto-settle override inherits, enables, disables, and resets without losing other overrides', () => {
  const idleCandidate: AutoSettleContext = {
    session: sessionSummary({ id: 'thread', updatedAt: now - 120 * 60_000 }),
    workspaceId: undefined,
    now,
    preferences: DEFAULT_PREFERENCES,
    ...idSets,
  }
  assert.equal(SidebarOrganization.autoSettleOverrideForSession(DEFAULT_PREFERENCES, 'thread'), 'inherit')
  assert.equal(SidebarOrganization.shouldScanForAutoSettle(DEFAULT_PREFERENCES), false)

  const enabled = SidebarOrganization.setAutoSettleOverride(DEFAULT_PREFERENCES, 'thread', 'enabled')
  assert.equal(SidebarOrganization.autoSettleOverrideForSession(enabled, 'thread'), 'enabled')
  assert.equal(SidebarOrganization.shouldScanForAutoSettle(enabled), true)
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...idleCandidate, preferences: enabled }), true)

  const disabled = SidebarOrganization.setAutoSettleOverride(
    { ...preferences, autoSettleSessionIds: ['other'], excludedSessionIds: ['globally-excluded'] },
    'thread',
    'disabled',
  )
  assert.equal(SidebarOrganization.autoSettleOverrideForSession(disabled, 'thread'), 'disabled')
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...idleCandidate, preferences: disabled }), false)
  const inherited = SidebarOrganization.setAutoSettleOverride(disabled, 'thread', 'inherit')
  assert.equal(SidebarOrganization.autoSettleOverrideForSession(inherited, 'thread'), 'inherit')
  assert.deepEqual(inherited.autoSettleSessionIds, ['other'])
  assert.deepEqual(inherited.autoSettleDisabledSessionIds, [])
  assert.deepEqual(inherited.excludedSessionIds, ['globally-excluded'])
  assert.equal(SidebarOrganization.isAutoSettleCandidate({ ...idleCandidate, preferences: { ...enabled, excludedSessionIds: ['thread'] } }), false)
  assert.equal(
    SidebarOrganization.isAutoSettleCandidate({
      ...idleCandidate,
      workspaceId: 'excluded-project',
      preferences: { ...enabled, excludedWorkspaceIds: ['excluded-project'] },
    }),
    false,
  )
})

test('session exclusion input trims, splits, and deduplicates ids without logging them', () => {
  assert.deepEqual(SidebarOrganization.parseSessionIds(' s1, s2\ns1;\t s3 '), ['s1', 's2', 's3'])
  assert.deepEqual(SidebarOrganization.parseSessionIds(' , ;\n '), [])
})

test('session lineage preserves direct parent identity and computes unbounded parent depth safely', () => {
  const byId = {
    root: sessionSummary({ id: 'root', displayTitle: 'Parent' }),
    child: sessionSummary({ id: 'child', displayTitle: 'Child', parentId: 'root' }),
    grandchild: sessionSummary({ id: 'grandchild', displayTitle: 'Grandchild', parentId: 'child' }),
  }
  assert.deepEqual(SidebarOrganization.sessionLineage(byId.grandchild, byId), {
    depth: 2,
    parentId: 'child',
    parentTitle: 'Child',
  })
  assert.deepEqual(SidebarOrganization.sessionLineage(sessionSummary({ id: 'orphan', parentId: 'missing' }), {}), {
    depth: 1,
    parentId: 'missing',
    parentTitle: 'missing',
  })
  assert.equal(
    SidebarOrganization.sessionLineage(byId.child, {
      ...byId,
      root: { ...byId.root, parentId: SessionId('child') },
    }).depth,
    1,
  )
})

test('child threads inherit the nearest known workspace through the parent chain', () => {
  const byId = {
    root: sessionSummary({ id: 'root' }),
    child: sessionSummary({ id: 'child', parentId: 'root' }),
    grandchild: sessionSummary({ id: 'grandchild', parentId: 'child' }),
  }
  assert.equal(SidebarOrganization.workspaceForLineage(byId.grandchild, byId, new Map([['root', 'workspace-a']])), 'workspace-a')
  assert.equal(SidebarOrganization.workspaceForLineage(byId.grandchild, byId, new Map()), undefined)
})

test('a fork continued in another project gets its own row; subagents and same-project forks stay folded', () => {
  const byId = {
    root: sessionSummary({ id: 'root' }),
    continued: sessionSummary({ id: 'continued', parentId: 'root' }),
    sameProjectFork: sessionSummary({ id: 'sameProjectFork', parentId: 'root' }),
    subagent: { ...sessionSummary({ id: 'subagent', parentId: 'root' }), origin: 'subagent' as const },
    unaccounted: sessionSummary({ id: 'unaccounted', parentId: 'root' }),
  }
  const projects = new Map([
    ['root', 'project-a'],
    ['continued', 'project-b'],
    ['sameProjectFork', 'project-a'],
    ['subagent', 'project-b'],
  ])
  const folds = (session: SessionSummary): boolean => SidebarOrganization.foldsUnderParent(session, byId, projects)
  assert.equal(folds(byId.root), false)
  assert.equal(folds(byId.continued), false)
  assert.equal(folds(byId.sameProjectFork), true)
  assert.equal(folds(byId.subagent), true)
  assert.equal(folds(byId.unaccounted), true)
  assert.equal(SidebarOrganization.withoutParent(byId.continued).parentId, undefined)
  assert.equal(SidebarOrganization.withoutParent(byId.root), byId.root)
})

test('the project filter answers every No folder scratch workspace as No project', () => {
  const project = workspaceView({ id: 'project', path: '/Users/me/dev/sonar' })
  const scratch = { ...workspaceView({ id: 'scratch', path: '/Users/me/.dsh/no-folder/2026-11-24-f2e542' }), title: 'No folder' }
  const otherScratch = { ...workspaceView({ id: 'other-scratch', path: '/Users/me/.dsh/no-folder/2026-11-26-f11572' }), title: 'No project' }
  const promoted = { ...workspaceView({ id: 'promoted', path: '/Users/me/.dsh/no-folder/2026-11-27-440df4' }), title: 'spike' }
  const scratchIds = SidebarOrganization.scratchWorkspaceIds([project, scratch, otherScratch, promoted])
  assert.deepEqual([...scratchIds], ['scratch', 'other-scratch'])
  assert.equal(SidebarOrganization.projectFilterKey('scratch', scratchIds), '')
  assert.equal(SidebarOrganization.projectFilterKey('other-scratch', scratchIds), '')
  assert.equal(SidebarOrganization.projectFilterKey(undefined, scratchIds), '')
  assert.equal(SidebarOrganization.projectFilterKey('project', scratchIds), 'project')
  assert.equal(SidebarOrganization.projectFilterKey('promoted', scratchIds), 'promoted')
})

test('a session without a workspace falls back to the project its recorded cwd belongs to', () => {
  const project = workspaceView({ id: 'project', path: '/dev/dshfiles' })
  const thread = workspaceView({ id: 'thread', path: '/dev/dshfiles-threads/thread-a', sessionIds: ['accounted'] })
  const workspaces = [project, thread]
  const map = SidebarOrganization.workspaceForSessions({
    workspaces,
    sessions: [
      sessionSummary({ id: 'accounted', cwd: '/dev/dshfiles-threads/thread-a' }),
      sessionSummary({ id: 'forgotten', cwd: '/dev/dshfiles-threads/thread-b' }),
      sessionSummary({ id: 'in-project', cwd: '/dev/dshfiles' }),
      sessionSummary({ id: 'nested', cwd: '/dev/dshfiles/plugins/thread-sidebar' }),
      sessionSummary({ id: 'unknown-repository', cwd: '/tmp/other-threads/thread-c' }),
      sessionSummary({ id: 'no-cwd' }),
    ],
  })
  assert.equal(map.get('accounted'), 'project')
  assert.equal(map.get('forgotten'), 'project')
  assert.equal(map.get('in-project'), 'project')
  assert.equal(map.get('nested'), undefined)
  assert.equal(map.get('unknown-repository'), undefined)
  assert.equal(map.get('no-cwd'), undefined)
})

test('a thread workspace in a custom threads directory is attributed to the project its VCS provider reported', () => {
  const project = workspaceView({ id: 'project', path: '/dev/dshfiles' })
  const thread = workspaceView({ id: 'thread', path: '/elsewhere/dshfiles/thread-a', sessionIds: ['accounted'] })
  const workspaces = [project, thread]
  const sessions = [sessionSummary({ id: 'accounted' }), sessionSummary({ id: 'forgotten', cwd: '/elsewhere/dshfiles/thread-b' })]
  const threadDirectories = new Map([['/elsewhere/dshfiles', '/dev/dshfiles']])

  const reported = SidebarOrganization.workspaceForSessions({ workspaces, sessions, threadDirectories })
  assert.equal(reported.get('accounted'), 'project')
  assert.equal(reported.get('forgotten'), 'project')
  assert.deepEqual(
    SidebarOrganization.projectWorkspaces({ workspaces, threadDirectories }).map(workspace => workspace.workspaceId),
    ['project'],
  )

  const unreported = SidebarOrganization.workspaceForSessions({ workspaces, sessions })
  assert.equal(unreported.get('accounted'), 'thread')
  assert.equal(unreported.get('forgotten'), undefined)
})

test('a deep link names the thread workspace the session lives in, not its owning project', () => {
  const project = workspaceView({ id: 'project', path: '/dev/dshfiles' })
  const thread = workspaceView({ id: 'thread', path: '/dev/dshfiles-threads/thread-a', sessionIds: ['accounted', 'shared'] })
  const deepLinks = SidebarOrganization.sessionWorkspaceIds([project, thread])
  assert.equal(deepLinks.get('accounted'), 'thread')
  assert.equal(deepLinks.get('shared'), 'thread')
  assert.equal(deepLinks.get('unaccounted'), undefined)
})

test('invalid stored preference data is rejected without exposing the raw value', () => {
  const raw = '{"session":"private-session-id","newerVersion":true}'
  assert.equal(SidebarPreferencesModel.decode(decodeJson(jsonValueSchema, raw)), null)
})

test('navigation preferences preserve independent order, visibility, and header mode', () => {
  const stored = SidebarPreferencesModel.decode({
    ...DEFAULT_PREFERENCES,
    headerMode: 'expanded',
    headerOrder: ['panel:files', 'search'],
    hiddenHeaderIds: ['new-thread'],
    footerOrder: ['footer:tasks', 'settings'],
    hiddenFooterIds: ['footer:tasks'],
  })
  assert.ok(stored)
  assert.equal(stored.headerMode, 'expanded')
  assert.deepEqual(stored.headerOrder, ['panel:files', 'search'])
  assert.deepEqual(stored.hiddenHeaderIds, ['new-thread'])
  assert.deepEqual(stored.footerOrder, ['footer:tasks', 'settings'])
  assert.deepEqual(stored.hiddenFooterIds, ['footer:tasks'])
})

test('parked ids, sidebar settings, and navigation choices round-trip through browser storage', () => {
  const localStorage = new MemoryStorage()
  vi.stubGlobal('localStorage', localStorage)

  try {
    const saved: SidebarPreferences = {
      ...DEFAULT_PREFERENCES,
      autoSettleEnabled: true,
      settledSessionIds: ['settled-session'],
      idleMinutes: 240,
      scanIntervalMinutes: 20,
      parkedSessionIds: ['parked-session'],
      headerMode: 'expanded',
      footerOrder: ['footer:tasks', 'settings'],
      hiddenFooterIds: ['footer:tasks'],
    }
    assert.equal(storedPreferences.set(saved), true)
    assert.notEqual(localStorage.getItem(PREFERENCES_STORAGE_KEY), null)
    storedPreferences.reload()
    assert.deepEqual(storedPreferences.get(), saved)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('header and footer entries use saved ordering and boundary-safe movement', () => {
  const entries = [
    { id: 'new-thread', order: -2 },
    { id: 'search', order: -1 },
    { id: 'panel:files', order: 0 },
  ]
  const ordered = SidebarOrganization.orderSidebarEntries(entries, ['panel:files', 'new-thread'])
  assert.deepEqual(
    ordered.map(entry => entry.id),
    ['panel:files', 'new-thread', 'search'],
  )
  assert.deepEqual(SidebarOrganization.moveSidebarEntry(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c'])
  assert.deepEqual(SidebarOrganization.moveSidebarEntry(['a', 'b', 'c'], 'a', -1), ['a', 'b', 'c'])
  assert.deepEqual(SidebarOrganization.moveSidebarEntry(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c'])
})

test('drag reordering moves to the dropped index in both directions', () => {
  // Forward past the source must not skip a slot: removing index 0 then
  // inserting at the pre-move index 2 would land the entry back at 1.
  assert.deepEqual(SidebarOrganization.reorderSidebarEntry(['a', 'b', 'c', 'd'], 0, 2), ['b', 'c', 'a', 'd'])
  assert.deepEqual(SidebarOrganization.reorderSidebarEntry(['a', 'b', 'c', 'd'], 3, 1), ['a', 'd', 'b', 'c'])
  assert.deepEqual(SidebarOrganization.reorderSidebarEntry(['a', 'b', 'c'], 1, 1), ['a', 'b', 'c'])
})

test('a pointer drag drops past every other icon centre it crosses', () => {
  const centers = [16, 50, 84, 118]
  assert.equal(SidebarOrganization.dropIndexAt({ centers, fromIndex: 0, position: 90 }), 2)
  assert.equal(SidebarOrganization.dropIndexAt({ centers, fromIndex: 3, position: 10 }), 0)
  assert.equal(SidebarOrganization.dropIndexAt({ centers, fromIndex: 1, position: 52 }), 1)
  assert.equal(SidebarOrganization.dropIndexAt({ centers, fromIndex: 0, position: 500 }), 3)
})

test('reordering the icon row keeps hidden entries in their saved slots', () => {
  const orderedIds = ['new', 'hidden', 'search', 'panel:a', 'panel:b']
  const visibleIds = ['new', 'search', 'panel:a', 'panel:b']
  assert.deepEqual(SidebarOrganization.reorderVisibleEntry({ orderedIds, visibleIds, fromVisible: 3, toVisible: 0 }), [
    'panel:b',
    'new',
    'hidden',
    'search',
    'panel:a',
  ])
  assert.deepEqual(SidebarOrganization.reorderVisibleEntry({ orderedIds, visibleIds, fromVisible: 0, toVisible: 2 }), [
    'hidden',
    'search',
    'panel:a',
    'new',
    'panel:b',
  ])
  assert.deepEqual(SidebarOrganization.reorderVisibleEntry({ orderedIds, visibleIds, fromVisible: 9, toVisible: 0 }), orderedIds)
})

test('drag reordering ignores an out-of-range or non-integer index', () => {
  assert.deepEqual(SidebarOrganization.reorderSidebarEntry(['a', 'b', 'c'], -1, 1), ['a', 'b', 'c'])
  assert.deepEqual(SidebarOrganization.reorderSidebarEntry(['a', 'b', 'c'], 0, 9), ['a', 'b', 'c'])
  assert.deepEqual(SidebarOrganization.reorderSidebarEntry(['a', 'b', 'c'], 5, 0), ['a', 'b', 'c'])
  assert.deepEqual(SidebarOrganization.reorderSidebarEntry(['a', 'b', 'c'], 0.5, 1), ['a', 'b', 'c'])
  assert.deepEqual(SidebarOrganization.reorderSidebarEntry(['a', 'b', 'c'], Number.NaN, 1), ['a', 'b', 'c'])
})

test('archive adapter explicitly refuses to stop Host activity', async () => {
  let request
  await SidebarOrganization.archiveWithoutStopping(async (sessionId, options) => {
    request = { sessionId, options }
  }, 'session-1')
  assert.deepEqual(request, { sessionId: 'session-1', options: { stopActivity: false } })
})

const activeRefusal = (kinds: readonly string[]) =>
  Object.assign(new Error('workspace session archive failed'), {
    rpcError: { code: 'workspace/session-active', message: 'active', details: { sessionId: 'session-1', activity: kinds.map(kind => ({ kind, items: [] })) } },
  })

test('archive stops a parked quota recovery, the only activity that waits for the user', async () => {
  const requests: { readonly stopActivity: boolean }[] = []
  await SidebarOrganization.archiveWithoutStopping(async (_sessionId, options) => {
    requests.push(options)
    if (!options.stopActivity) throw activeRefusal(['quota-continuation'])
  }, 'session-1')
  assert.deepEqual(requests, [{ stopActivity: false }, { stopActivity: true }])
})

test('archive still refuses when anything other than a quota recovery is running', async () => {
  const requests: { readonly stopActivity: boolean }[] = []
  await assert.rejects(
    SidebarOrganization.archiveWithoutStopping(async (_sessionId, options) => {
      requests.push(options)
      throw activeRefusal(['quota-continuation', 'turn'])
    }, 'session-1'),
  )
  assert.deepEqual(requests, [{ stopActivity: false }])
})

test('an archive refused for a Session the Host does not have reads as missing; other refusals do not', () => {
  const refusal = (code: string) => Object.assign(new Error('workspace session archive failed'), { rpcError: { code, message: code } })
  assert.equal(SidebarOrganization.isMissingSessionRefusal(refusal('session/not-found')), true)
  assert.equal(SidebarOrganization.isMissingSessionRefusal(activeRefusal(['turn'])), false)
  assert.equal(SidebarOrganization.isMissingSessionRefusal(new Error('Host unavailable')), false)
})

test('footer and icon-row overflow keep whole items and reserve the More control only when something overflows', () => {
  assert.deepEqual(SidebarOrganization.fitItems({ widths: [80, 120], available: 208, gap: 8, reserve: 36 }), [true, true])
  assert.deepEqual(SidebarOrganization.fitItems({ widths: [80, 120], available: 200, gap: 8, reserve: 36 }), [true, false])
  assert.deepEqual(SidebarOrganization.fitItems({ widths: [80, 120, 40], available: 100, gap: 8, reserve: 36 }), [false, false, true])
  assert.deepEqual(SidebarOrganization.fitItems({ widths: [90, 250, 70], available: 260, gap: 8, reserve: 36 }), [true, false, true])
  assert.deepEqual(SidebarOrganization.fitItems({ widths: [], available: 0, gap: 8, reserve: 36 }), [])
})

test('a footer seat that renders nothing never overflows and takes no gap', () => {
  assert.deepEqual(SidebarOrganization.fitItems({ widths: [190, 0, 0, 0], available: 150, gap: 8, reserve: 36 }), [false, true, true, true])
  assert.deepEqual(SidebarOrganization.fitItems({ widths: [0, 190], available: 150, gap: 8, reserve: 36 }), [true, false])
  assert.deepEqual(SidebarOrganization.fitItems({ widths: [190, 0], available: 200, gap: 8, reserve: 36 }), [true, true])
})

test('row hover actions keep the saved order and append an action the saved order missed', () => {
  assert.deepEqual(SidebarOrganization.orderRowActions(DEFAULT_PREFERENCES.rowActionOrder), [...DEFAULT_PREFERENCES.rowActionOrder])
  assert.deepEqual(SidebarOrganization.orderRowActions(['restore', 'pin', 'pin']), [
    'restore',
    'pin',
    'resume',
    'resumeDismiss',
    'aside',
    'park',
    'settle',
    'mute',
    'archive',
  ])
  assert.deepEqual(SidebarOrganization.orderRowActions([]), [...THREAD_ROW_ACTIONS])
  assert.deepEqual(SidebarOrganization.orderRowActions(['resume', 'aside']), [
    'resume',
    'aside',
    'resumeDismiss',
    'pin',
    'park',
    'settle',
    'mute',
    'archive',
    'restore',
  ])
})

test('the shipped row order lists every hover action once, with settle in archive slot', () => {
  assert.deepEqual([...DEFAULT_THREAD_ROW_ACTION_ORDER].sort(), [...THREAD_ROW_ACTIONS].sort())
  assert.equal(DEFAULT_THREAD_ROW_ACTION_ORDER.indexOf('settle'), THREAD_ROW_ACTIONS.indexOf('archive'))
  assert.equal(DEFAULT_THREAD_ROW_ACTION_ORDER.at(-1), 'restore')
})

test('a running grandchild under any of several roots blocks them, found in one pass like the per-root check', () => {
  const sessions = [
    { id: 'root', running: false, blank: false },
    { id: 'blank-middle', running: false, blank: true, parentId: 'root' },
    { id: 'grandchild', running: true, blank: false, parentId: 'blank-middle' },
    { id: 'other', running: false, blank: false },
    { id: 'self-running', running: true, blank: false },
  ]
  for (const roots of [['root'], ['other'], ['self-running'], ['other', 'root']]) {
    assert.equal(
      SidebarOrganization.hasRunningDescendantOfAny({ sessionIds: new Set(roots), sessions }),
      roots.some(sessionId => SidebarOrganization.hasRunningDescendant({ sessionId, sessions })),
    )
  }
  assert.equal(SidebarOrganization.hasRunningDescendantOfAny({ sessionIds: new Set(['root']), sessions }), true)
})
