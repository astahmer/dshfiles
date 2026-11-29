// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { HeaderThreadActions } from './header-actions.js'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MenuActionView } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { storedPreferences, PREFERENCES_STORAGE_KEY } from './preferences.js'
import { SidebarStateProvider } from './sidebar-state.js'
import { DEFAULT_PREFERENCES } from './organization.js'

const labels = {
  threadSidebarPin: 'Pin',
  threadSidebarUnpin: 'Unpin',
  threadSidebarPark: 'Park',
  threadSidebarUnpark: 'Unpark',
  threadSidebarArchive: 'Archive',
  threadSidebarRestore: 'Restore',
  threadSidebarSettle: 'Settle',
  threadSidebarUnsettle: 'Unsettle',
  threadSidebarMute: 'Mute thread',
  threadSidebarMuted: 'Muted',
  threadSidebarMuteFor1Hour: 'For 1 hour',
  threadSidebarMuteFor8Hours: 'For 8 hours',
  threadSidebarMuteFor24Hours: 'For 24 hours',
  threadSidebarMuteUntilTomorrow: 'Until tomorrow morning',
  threadSidebarMuteFor1Week: 'For 1 week',
  threadSidebarMuteForever: 'Until I unmute it',
  threadSidebarUnmute: 'Unmute',
  threadSidebarActionFailure: 'Could not update thread',
  threadSidebarCopyId: 'Copy thread ID',
  threadSidebarCopyLink: 'Copy thread link',
  threadSidebarIdCopied: 'Thread ID copied.',
  threadSidebarLinkCopied: 'Thread link copied.',
  threadSidebarClipboardFailure: 'Could not access the clipboard.',
  threadSidebarThreadActions: 'Thread actions',
  threadSidebarMoreThreadActions: 'More thread actions',
  threadSidebarReferencedBy: 'Referenced by',
  threadSidebarFindInThread: 'Find in thread',
  threadSidebarTurns: 'Turns',
} satisfies Readonly<Record<string, string>>

const NO_THREAD_DIRECTORIES: ReadonlyMap<string, string> = new Map()
const labelFor = (key: string): string => Object.entries(labels).find(([label]) => label === key)?.[1] ?? key

type ClusterResize = (entries: readonly { readonly contentRect: { readonly width: number } }[]) => void
const resizeCallbacks: ClusterResize[] = []
class RecordingResizeObserver {
  constructor(callback: ClusterResize) {
    resizeCallbacks.push(callback)
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const resizeTitleCluster = (width: number): void => {
  act(() => {
    for (const callback of resizeCallbacks) callback([{ contentRect: { width } }])
  })
}

const mount = (options?: { archived?: boolean; blank?: boolean; running?: boolean; failPin?: boolean; nativeHeader?: boolean; pinned?: boolean }) => {
  const sessionId = SessionId('s1')
  const session: SessionSummary = {
    id: sessionId,
    title: 'Thread',
    displayTitle: 'Thread',
    cwd: '/workspace',
    updatedAt: 1,
    running: options?.running ?? false,
    blank: options?.blank ?? false,
    retainedBy: {},
  }
  const sessions: SessionListState = { ids: [sessionId], byId: { [sessionId]: session }, phase: 'ready', projectionsBySession: {} }
  const workspaces: WorkspaceSnapshot = {
    items: [],
    archivedSessionIds: options?.archived ? [sessionId] : [],
    pinnedSessionIds: options?.pinned ? [sessionId] : [],
    state: 'idle',
    phase: 'ready',
    error: null,
  }
  const pinSession = vi.fn(async () => {
    if (options?.failPin === true) throw new Error('pin failed')
  })
  const unpinSession = vi.fn(async () => {})
  const source = createSnapshotStore<readonly MenuActionView[]>([])
  const resolution = { source, ready: Promise.resolve(), select: vi.fn(), dispose: vi.fn() }
  const contextMenus = { resolve: vi.fn(() => resolution) }
  const headerActionProps: Parameters<typeof HeaderThreadActions>[0] = {
    sessionId,
    contextMenus,
    useSessions: select => select(sessions),
    useWorkspaces: select => select(workspaces),
    archiveSession: vi.fn(async () => {}),
    unarchiveSession: vi.fn(async () => {}),
    pinSession,
    unpinSession,
    openThread: vi.fn(),
    continueInProject: vi.fn(async () => sessionId),
    useThreadDirectories: () => NO_THREAD_DIRECTORIES,
    t: key => labelFor(key),
  }
  const actions = (
    <SidebarStateProvider>
      <HeaderThreadActions {...headerActionProps} />
    </SidebarStateProvider>
  )
  const view = render(
    options?.nativeHeader === true ? (
      <div>
        <div>
          <nav>Thread</nav>
        </div>
        <div>{actions}</div>
        <div data-conversation-header-corner="" />
      </div>
    ) : (
      actions
    ),
  )
  return { ...view, pinSession, unpinSession, contextMenus, resolution, source }
}

const openMoreMenu = (): void => {
  fireEvent.keyDown(screen.getByRole('button', { name: 'More thread actions' }), { key: 'ArrowDown' })
}

beforeEach(() => {
  localStorage.clear()
  storedPreferences.remove()
  resizeCallbacks.length = 0
  vi.stubGlobal('ResizeObserver', RecordingResizeObserver)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('HeaderThreadActions', () => {
  it('merges live native header contributions into the same menu and disposes them on close', () => {
    const header = mount()
    expect(header.contextMenus.resolve).not.toHaveBeenCalled()
    openMoreMenu()
    expect(header.contextMenus.resolve).toHaveBeenCalledWith({ kind: 'sessionHeader', value: { sessionId: 's1' } })
    act(() => header.source.set([{ id: 'native-action', label: 'Native header action' }, { id: 'disabled', label: 'Unavailable', disabled: true }]))
    expect(screen.getByRole('menuitem', { name: 'Park' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Unavailable' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Native header action' }))
    expect(header.resolution.select).toHaveBeenCalledWith('native-action')
    expect(header.resolution.dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps Pin as an icon button and moves Park into the More menu', () => {
    const header = mount()
    expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['Copy thread link', 'Pin', 'More thread actions'])
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    expect(header.pinSession).toHaveBeenCalledWith('s1')

    openMoreMenu()
    expect(screen.queryByRole('menuitem', { name: 'Pin' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Park' }))
    expect(localStorage.getItem(PREFERENCES_STORAGE_KEY)).not.toBeNull()
  })

  it('folds Pin into the More menu when the native title has no room, and restores it once there is', () => {
    const header = mount({ nativeHeader: true })
    resizeTitleCluster(120)
    expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull()
    openMoreMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin' }))
    expect(header.pinSession).toHaveBeenCalledWith('s1')

    resizeTitleCluster(180)
    expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull()
    resizeTitleCluster(600)
    expect(screen.getByRole('button', { name: 'Pin' })).toBeTruthy()
  })

  it('snoozes the current thread until tomorrow morning, then offers Unmute', () => {
    mount()
    openMoreMenu()
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Mute thread' }), { key: 'ArrowRight' })
    expect(screen.getByRole('menuitem', { name: 'Unmute' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Until tomorrow morning' }))
    const wake = new Date(storedPreferences.get()?.mutedThreads.s1?.until ?? 0)
    expect(wake.getHours()).toBe(9)
    expect(wake.getTime()).toBeGreaterThan(Date.now())
    expect(storedPreferences.get()?.mutedThreads.s1?.activityAt).toBe(1)
    openMoreMenu()
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Muted' }), { key: 'ArrowRight' })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unmute' }))
    expect(storedPreferences.get()?.mutedThreads).toEqual({})
  })

  it('offers only restore for archived threads and omits controls for blank ones', () => {
    mount({ archived: true })
    expect(screen.queryByRole('button', { name: 'Pin' })).toBeNull()
    openMoreMenu()
    // Find in thread (with its ⌘F / Ctrl+F keycap) and Turns lead the menu, archived or not: reading tools, not lifecycle verbs.
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Find in threadCtrlF',
      'Turns',
      'Restore',
      'Copy thread ID',
      'Copy thread link',
      'Referenced by',
    ])
    cleanup()
    mount({ blank: true })
    expect(screen.queryByRole('group', { name: 'Thread actions' })).toBeNull()
  })

  it('offers the thread-reference submenu without resolving it until it opens', () => {
    mount()
    openMoreMenu()

    expect(screen.getByRole('menuitem', { name: 'Referenced by' })).toBeTruthy()
    expect(screen.queryByText('Looking for referencing threads…')).toBeNull()
  })

  it('offers copy thread ID and link actions in the header menu', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    window.history.replaceState({}, '', '/?token=private#section')
    mount()
    openMoreMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy thread ID' }))
    await vi.waitFor(() => expect(screen.getByRole('status').textContent).toBe('Thread ID copied.'))
    expect(writeText).toHaveBeenCalledWith('s1')

    fireEvent.click(screen.getByRole('button', { name: 'Copy thread link' }))
    await vi.waitFor(() => expect(screen.getByRole('status').textContent).toBe('Thread link copied.'))
    expect(writeText).toHaveBeenCalledWith('http://localhost:3000/?thread=s1')
  })

  it('settles and unsets the thread from the header menu', async () => {
    storedPreferences.set({ ...DEFAULT_PREFERENCES, parkedSessionIds: ['s1'] })
    const header = mount({ pinned: true })
    openMoreMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Settle' }))
    await vi.waitFor(() => expect(storedPreferences.get()?.settledSessionIds).toContain('s1'))
    expect(storedPreferences.get()?.settledAt.s1).toBeGreaterThan(0)
    expect(storedPreferences.get()?.parkedSessionIds).toEqual([])
    await vi.waitFor(() => expect(header.unpinSession).toHaveBeenCalledWith('s1'))

    cleanup()
    const settledHeader = mount({ pinned: true })
    openMoreMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unsettle' }))
    expect(storedPreferences.get()?.settledSessionIds).not.toContain('s1')
    expect(settledHeader.unpinSession).not.toHaveBeenCalled()
  })

  it('disables park, settle and archive while a thread is running', () => {
    mount({ running: true })
    openMoreMenu()
    expect(screen.getByRole('menuitem', { name: 'Park' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('menuitem', { name: 'Settle' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('menuitem', { name: 'Archive' }).getAttribute('aria-disabled')).toBe('true')
  })

  it('reports failed Host mutations beside the action', async () => {
    const header = mount({ failPin: true })
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    await vi.waitFor(() => expect(header.pinSession).toHaveBeenCalledOnce())
    expect((await screen.findByRole('alert')).textContent).toBe('Could not update thread')
  })
})
