import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@dshfiles/plugin-ui/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@dshfiles/plugin-ui/components/ui/popover'
import { Spinner } from '@dshfiles/plugin-ui/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { ChevronDownIcon, CloudDownloadIcon, FolderIcon, GitBranchIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { MENU_CHECK_INDICATOR_CLASS, MenuCheckGlyph } from '@dshfiles/plugin-ui/components/ui/menu-check'
import { runHostRequest } from '@dshfiles/plugin-ui/lib/host-request'
import { workspaceListed } from '@dshfiles/plugin-ui/lib/workspace-listed'
import { createStoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import { createActor, useSelector, type ActorRefFrom } from '@dshfiles/plugin-ui/machine'
import { useQuery, useQueryClient, type QueryClient } from '@dshfiles/plugin-ui/query'
import { useApi, useContract, useSettings } from '@dshfiles/dshx/client'
import { projectLifecycleApi } from '@dshfiles/workspace-folder-picker/project-lifecycle-api'
import { RepositorySetup } from '@dshfiles/workspace-folder-picker/repository-setup-contract'
import { HostChip, multiHostApi } from '@dshfiles/multi-host/destination'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Schema } from 'effect'
import { jjIntegrationApi, threadWorkspaceNameEffect, type DestinationView } from './api.js'
import { BookmarkConflictAction } from './bookmark-conflict-dialog.js'
import type { JjIntegrationTranslate } from './locales.js'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { mainViewSessionId, mainViewSessionVisitId } from './main-view-session.js'
import { resolveNewThreadWorkspaceId } from './new-thread-workspace.js'
import { workspaceHasOtherSession } from './thread-session-ownership.js'
import { jjIntegrationSettings } from './settings.js'
import {
  WorkspaceToggle,
  workspaceToggleMachine,
  type ProvisionedDestination,
  type ProvisionInput,
  type SpareWorkspace,
  type ToggleRequest,
  type WorkspaceToggleClient,
} from './workspace-toggle-machine.js'

export type WorkspaceToggleActor = ActorRefFrom<typeof workspaceToggleMachine>

export interface DestinationBarServices {
  readonly workspaces: IWorkspaces
  readonly sessions: ISessions
  readonly openWorkspace: (workspaceId: string, signal: AbortSignal) => Promise<void>
  readonly pickWorkspace: (workspaceId: string) => boolean
  readonly bindWorkspacePicker: (pick: (workspaceId: string) => void) => () => void
  /** The Session the main view shows, from the native selection; the Session list only counts retains. */
  readonly shownSessionId: { readonly getSnapshot: () => SessionId | undefined; readonly subscribe: (listener: () => void) => () => void }
  /** Open a Session; `replacing` names the New thread whose tab it takes over, so that tab does not stay behind. */
  readonly openSession: (input: { readonly sessionId: string; readonly replacing: string | undefined }) => void | Promise<void>
}

/** The host chip leads the native row; `display: contents` lets each chip of the bar be an item of that row. */
export const HostChipSlot = (props: { readonly localProjectPath?: string | undefined }) => (
  <span className="dshx-root dshx:inline-flex dshx:items-center" style={{ order: -1 }}>
    <HostChip api={useApi(multiHostApi)} localProjectPath={props.localProjectPath} />
  </span>
)

type WorkspaceChoice = 'own' | 'in-place'

const noSpares: Readonly<Record<string, SpareWorkspace>> = {}

const storedSpares = createStoredValue({
  key: 'dshfiles-jj-integration.spare-workspaces',
  schema: Schema.Record(Schema.String, Schema.Struct({ workspaceId: Schema.String, name: threadWorkspaceNameEffect })),
  fallback: noSpares,
})

const randomThreadName = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(3))
  return `thread-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
}

const threadNameOf = (path: string | undefined): string | null => {
  const name = path?.split(/[\\/]/u).at(-1)
  return name !== undefined && Schema.is(threadWorkspaceNameEffect)(name) ? name : null
}

/**
 * The workspace toggle outlives the New-thread screen: opening the new destination remounts it, and a per-mount
 * machine would forget the thread it just moved and move it again. The plugin starts one actor in its setup.
 */
export const startWorkspaceToggle = (input: {
  readonly provision: (input: ProvisionInput, options: { readonly signal: AbortSignal }) => Promise<ProvisionedDestination>
  readonly services: DestinationBarServices
  readonly t: JjIntegrationTranslate
  readonly queryClient: QueryClient
}): WorkspaceToggleActor => {
  const { services, t, queryClient } = input
  const client: WorkspaceToggleClient = {
    provision: (provisionInput, signal) => input.provision(provisionInput, { signal }),
    listed: async workspaceId => {
      await workspaceListed({ workspaces: services.workspaces, workspaceId })
    },
    open: (workspaceId, signal) => services.openWorkspace(workspaceId, signal),
    findSpare: key => {
      const spare = storedSpares.get()[key]
      if (spare === undefined) return undefined
      const workspace = services.workspaces.list.getSnapshot().items.find(item => item.workspaceId === spare.workspaceId)
      const sessions = services.sessions.list.getSnapshot().byId
      const blankAndExclusive =
        workspace !== undefined && workspace.sessionIds.length === 1 && workspace.sessionIds.every(sessionId => sessions[sessionId]?.blank === true)
      return blankAndExclusive ? spare : undefined
    },
    keepSpare: (key, spare) => void storedSpares.set({ ...storedSpares.get(), [key]: spare }),
    consumeSpare: (key, spare) => {
      const stored = storedSpares.get()
      if (stored[key]?.workspaceId !== spare.workspaceId) return
      const next = { ...stored }
      delete next[key]
      void storedSpares.set(next)
    },
    generateName: randomThreadName,
    preparationTimeoutReason: () => t('workspaceDestinationUnavailable'),
  }
  const actor = createActor(workspaceToggleMachine, { input: { client } })
  actor.on('switched', event => {
    void queryClient.invalidateQueries({ queryKey: ['jj-integration', 'destination', event.workspaceId] })
    void queryClient.invalidateQueries({ queryKey: ['jj-integration', 'repositories'] })
  })
  return actor.start()
}

const useWorkspaceToggle = (actor: WorkspaceToggleActor, sessionId: string | undefined) => {
  const pending = useSelector(actor, snapshot => snapshot.context.pending)
  // A resolved destination is authoritative about isolation; until then the arrival's default says what it will take.
  const deferredIsolation = useSelector(actor, snapshot => {
    if (sessionId === undefined) return undefined
    const move = snapshot.context.deferred.find(candidate => candidate.sessionId === sessionId)
    return move === undefined ? undefined : (move.request?.isolate ?? move.wantsIsolation)
  })
  const error = useSelector(actor, snapshot => snapshot.context.error)
  const busy = useSelector(actor, snapshot => !snapshot.matches('idle'))
  // A committed first send whose destination the Host has not named yet still needs that answer, so its query must
  // stay enabled while every other part of a switch may skip it.
  const awaitingDestination = useSelector(actor, snapshot => snapshot.matches('preparing'))
  const events = useMemo(
    () => ({
      toggle: (request: ToggleRequest, visitId: string | undefined) => actor.send({ type: 'toggle', request, visitId }),
      arrive: (input: { readonly visitId: string; readonly sessionId: string; readonly workspaceId: string; readonly isolateByDefault: boolean }) =>
        actor.send({ type: 'arrive', ...input }),
      resolved: (visitId: string, request: ToggleRequest | null) => actor.send({ type: 'resolved', visitId, request }),
    }),
    [actor],
  )
  return { ...events, pending, deferredIsolation, awaitingDestination, error, busy }
}

/** Whether the main view holds a Session that is no longer blank: a sent thread whose first turn has not rendered yet. */
const useMainViewHoldsSentSession = (services: DestinationBarServices): boolean =>
  useSyncExternalStore(
    useCallback((listener: () => void) => services.sessions.list.subscribe(listener), [services]),
    useCallback(() => {
      const { ids, byId } = services.sessions.list.getSnapshot()
      return ids.some(id => {
        const session = byId[id]
        return session !== undefined && !session.blank && (session.retainedBy.mainView ?? 0) > 0
      })
    }, [services]),
  )

/** The selected main-view Session and its workspace; only a blank Session can drive New-thread moves. */
const useComposerWorkspace = (services: DestinationBarServices, selectedWorkspaceId: string | undefined) => {
  // Read each store through the service on every call, as the rest of this file does; a detached store loses its owner.
  const sessions = useSyncExternalStore(
    useCallback((listener: () => void) => services.sessions.list.subscribe(listener), [services]),
    useCallback(() => services.sessions.list.getSnapshot(), [services]),
  )
  const workspaces = useSyncExternalStore(
    useCallback((listener: () => void) => services.workspaces.list.subscribe(listener), [services]),
    useCallback(() => services.workspaces.list.getSnapshot(), [services]),
  )
  const sessionId = mainViewSessionId(sessions)
  const session = sessionId === undefined ? undefined : sessions.byId[sessionId]
  if (session === undefined) return null
  const workspaceId = resolveNewThreadWorkspaceId({
    selectedWorkspaceId,
    sessionId: session.id,
    sessionCwd: session.cwd,
    workspaces: workspaces.items,
  })
  if (workspaceId === undefined) return null
  const workspace = workspaces.items.find(item => item.workspaceId === workspaceId)
  const occupied = session.blank && workspaceHasOtherSession({ sessionId: session.id, workspaceSessionIds: workspace?.sessionIds })
  return {
    sessionId: session.blank ? session.id : undefined,
    visitId: mainViewSessionVisitId(session.id),
    workspaceId,
    occupied: session.blank ? occupied : true,
    path: workspace?.path ?? session.cwd,
  }
}

/**
 * A project that is not a Jujutsu repository yet: the composer's workspace segment has nothing to offer, so it says so
 * and offers the same guarded writes the folder picker does — colocated init for a Git checkout, init in place for a
 * plain folder. Nothing is initialized without the click, and the segment turns into the real one once the Host reports
 * a repository.
 */
const NotARepository = (props: { readonly t: JjIntegrationTranslate; readonly path: string | undefined; readonly onEnabled: () => void }) => {
  const setup = useContract(RepositorySetup)
  const lifecycle = useApi(projectLifecycleApi)
  const inspection = useQuery({
    queryKey: ['jj-integration', 'inspect-not-a-repository', props.path ?? ''],
    enabled: props.path !== undefined,
    queryFn: () => lifecycle.inspect({ path: props.path ?? '' }),
    retry: false,
    staleTime: 30_000,
  })
  const [enabling, setEnabling] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const found = inspection.data
  let verb: 'enable' | 'initialize' | null = null
  if (found?.kind === 'none') verb = 'initialize'
  else if (found?.kind === 'git' && found.canEnableJujutsu) verb = 'enable'
  const run = async (): Promise<void> => {
    if (props.path === undefined || verb === null) return
    setEnabling(true)
    setFailure(null)
    try {
      if (verb === 'enable') {
        if (setup.status !== 'active') return
        await setup.value.enableJujutsu({ path: props.path })
      } else {
        await lifecycle.initProject({ path: props.path })
      }
      props.onEnabled()
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setEnabling(false)
    }
  }
  const label = verb === 'initialize' ? props.t('initializeRepository') : props.t('enableJujutsu')
  const hint = verb === 'initialize' ? props.t('initializeRepositoryHint') : props.t('enableJujutsuHint')
  const unavailable = verb === 'enable' && setup.status !== 'active'
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            data-run-segment="workspace"
            className="dshx:inline-flex dshx:h-7 dshx:items-center dshx:gap-1.5 dshx:px-2 dshx:text-sm dshx:text-muted-foreground"
          >
            <FolderIcon className="dshx:size-3.5" />
            {props.t('notJjRepository')}
          </span>
        </TooltipTrigger>
        <TooltipContent className="dshx:max-w-72">{found?.reason ?? props.t('workspaceSegmentNoVcs')}</TooltipContent>
      </Tooltip>
      {verb === null || unavailable ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="dshx:h-7 dshx:gap-1.5 dshx:px-2 dshx:text-sm"
              data-enable-jujutsu=""
              disabled={enabling}
              onClick={() => void run()}
            >
              {enabling ? <Spinner className="dshx:size-3.5" /> : null}
              {enabling ? props.t('enableJujutsuRunning') : label}
            </Button>
          </TooltipTrigger>
          <TooltipContent className="dshx:max-w-72">{hint}</TooltipContent>
        </Tooltip>
      )}
      {failure === null ? null : (
        <span role="alert" className="dshx:text-xs dshx:text-destructive">
          {props.t('enableJujutsuFailed', { message: failure })}
        </span>
      )}
    </>
  )
}

/**
 * Where a new thread runs on this machine, chosen before its first message: the jj bookmark it starts from and
 * whether it gets its own jj workspace, rendered in the native New thread row beside its project chip after the host chip.
 * The toggle flips at once and names the thread workspace while the Host creates it; a Send waits only if submitted before it is ready.
 */
export const DestinationBar = (props: {
  readonly workspaceId: string | undefined
  readonly services: DestinationBarServices
  readonly toggle: WorkspaceToggleActor
  readonly t: JjIntegrationTranslate
}) => {
  const { t, services } = props
  const api = useApi(jjIntegrationApi)
  const [branchOpen, setBranchOpen] = useState(false)
  const queryClient = useQueryClient()
  const composerWorkspace = useComposerWorkspace(services, props.workspaceId)
  const toggle = useWorkspaceToggle(props.toggle, composerWorkspace?.sessionId)
  const workspaceId = props.workspaceId ?? composerWorkspace?.workspaceId ?? null
  const destination = useQuery({
    queryKey: ['jj-integration', 'destination', workspaceId ?? '', composerWorkspace?.sessionId ?? ''],
    // While a new thread is moving, the destination it leaves does not matter; asking would only slow jj down. A
    // first send waiting for its destination still needs that answer.
    enabled: workspaceId !== null && (!toggle.busy || toggle.awaitingDestination),
    queryFn: async ({ signal }) => {
      const input =
        composerWorkspace?.sessionId === undefined
          ? { workspaceId: workspaceId ?? '' }
          : { workspaceId: workspaceId ?? '', sessionId: composerWorkspace.sessionId }
      try {
        return await runHostRequest({ signal, timeoutMs: 30_000, request: hostSignal => api.destination(input, { signal: hostSignal }) })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (composerWorkspace?.sessionId === undefined || !/sessionId|unrecognized|unknown key/iu.test(message)) throw error
        return runHostRequest({
          signal,
          timeoutMs: 30_000,
          request: hostSignal => api.destination({ workspaceId: workspaceId ?? '' }, { signal: hostSignal }),
        })
      }
    },
  })
  // While a new thread is moving, its workspace changes mid-switch and the Host has not described the new one yet;
  // keep the destination the thread is leaving so its bookmark and toggle stay in the row instead of blinking out.
  const lastDestination = useRef<DestinationView | undefined>(undefined)
  useEffect(() => {
    if (destination.data !== undefined) lastDestination.current = destination.data
  }, [destination.data])
  const settings = useSettings(jjIntegrationSettings).value
  const isolateByDefault = settings?.isolateByDefault ?? false
  const [mountId] = useState(() => randomUUID())
  const newThreadSessionId = composerWorkspace?.sessionId ?? null
  const newThreadId = composerWorkspace?.sessionId === undefined ? null : composerWorkspace.visitId
  const occupied = destination.data?.ownedByAnotherSession ?? composerWorkspace?.occupied ?? true
  const inThreadWorkspace = composerWorkspace?.path === undefined ? null : threadNameOf(composerWorkspace.path) !== null

  // A New thread opens its composer at once wherever it was started. With isolation on by default the move waits for
  // its first send, so nothing is provisioned for a thread the user abandons; with it off a thread that inherited
  // another thread's workspace moves back to the project checkout, which creates nothing.
  const { arrive, resolved } = toggle
  // The blank thread is already alone in a thread workspace: it has its destination, and settling here keeps the
  // machine out of the destination lookup — which disables its query and holds Send — when the Host would only answer
  // that no move is needed.
  const ownsThreadWorkspace = WorkspaceToggle.hostConfirmedOwnThreadWorkspace({
    inThreadWorkspace: inThreadWorkspace === true,
    clientOccupied: composerWorkspace?.occupied,
    destination: destination.data,
  })
  useEffect(() => {
    if (newThreadId === null || newThreadSessionId === null || workspaceId === null) return
    arrive({ visitId: newThreadId, sessionId: newThreadSessionId, workspaceId, isolateByDefault })
    if (ownsThreadWorkspace) resolved(newThreadId, null)
  }, [arrive, isolateByDefault, newThreadId, newThreadSessionId, ownsThreadWorkspace, resolved, workspaceId])
  useEffect(() => {
    if (newThreadId === null || workspaceId === null || destination.data === undefined) return
    const defaultBookmark = destination.data.targetBookmark ?? settings?.bookmark
    resolved(newThreadId, WorkspaceToggle.defaultDestinationMove({ destination: destination.data, workspaceId, defaultBookmark }))
  }, [destination.data, newThreadId, resolved, settings?.bookmark, workspaceId])

  const current = destination.data ?? (toggle.busy ? lastDestination.current : undefined)
  const rootSelectionHandledFor = useRef<string | null>(null)
  const rootSelectionVisitId = composerWorkspace?.visitId ?? mountId
  // A thread that was just sent is no longer blank, yet its empty-thread screen (and this bar) stays mounted until its
  // first turn renders. `composerWorkspace` only describes a blank main-view Session, so it cannot tell that screen
  // from an empty one: ask the Session list whether the main view holds any Session at all. Redirecting a sent thread
  // would open a fresh New thread in the project root on every visit to it, each one a new tab.
  const showsSentThread = useMainViewHoldsSentSession(services)
  useEffect(() => {
    if (rootSelectionHandledFor.current === rootSelectionVisitId || workspaceId === null || current === undefined || toggle.busy) return
    rootSelectionHandledFor.current = rootSelectionVisitId
    if (
      showsSentThread ||
      newThreadId !== null ||
      current.vcs === 'none' ||
      !current.isolated ||
      current.projectWorkspaceId === null ||
      current.projectWorkspaceId === workspaceId
    )
      return
    services.pickWorkspace(current.projectWorkspaceId)
  }, [current, newThreadId, rootSelectionVisitId, services, showsSentThread, toggle.busy, workspaceId])
  const projectId = current?.projectWorkspaceId ?? workspaceId ?? ''
  const refusedPath = services.workspaces.list.getSnapshot().items.find(item => item.workspaceId === projectId)?.path
  const localProjectPath = services.workspaces.list.getSnapshot().items.find(item => item.workspaceId === projectId)?.path
  // jj and git repositories both offer isolation and a bookmark (git: branch) to start from.
  const isJj = current !== undefined && current.vcs !== 'none'
  const isolated = toggle.pending?.isolate ?? toggle.deferredIsolation ?? current?.isolated === true
  // The project's own main branch (Settings › Projects); the global setting on a Host that does not report one.
  const defaultBookmark = current?.targetBookmark ?? settings?.bookmark
  const bookmark = current === undefined ? null : WorkspaceToggle.startingBookmark({ destination: current, isolated, defaultBookmark })
  const [segmentOpen, setSegmentOpen] = useState(false)
  const remoteBookmarks = current?.remoteBookmarks ?? []
  // The move a refusal answered: once the user resolves a conflicted bookmark, it runs again as asked.
  const lastMove = useRef<{ readonly isolate: boolean; readonly base?: string } | null>(null)
  // A move that went through is not one to run again after a later refusal.
  useEffect(() => {
    if (!toggle.busy && toggle.error === null) lastMove.current = null
  }, [toggle.busy, toggle.error])
  const move = (request: { readonly isolate: boolean; readonly base?: string }): void => {
    lastMove.current = request
    const leavingPath =
      current?.isolated === true ? services.workspaces.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)?.path : undefined
    const leavingName = threadNameOf(leavingPath)
    let toggleRequest: ToggleRequest = {
      ...request,
      projectWorkspaceId: projectId,
      // Another thread's workspace is not a spare: only an unused one is kept for reuse.
      leaving: workspaceId !== null && leavingName !== null && !occupied ? { workspaceId, name: leavingName } : null,
      leavingBase: current?.bookmark ?? null,
    }
    // The Host fetches a remote bookmark before starting from it; no spare made earlier stands in.
    if (request.isolate && request.base !== undefined && remoteBookmarks.includes(request.base)) toggleRequest = { ...toggleRequest, fetchesBase: true }
    toggle.toggle(toggleRequest, newThreadId ?? undefined)
  }
  const chip = 'dshx:h-7 dshx:gap-1.5 dshx:px-2 dshx:text-sm dshx:font-medium'
  const choose = (choice: WorkspaceChoice): void => {
    setSegmentOpen(false)
    const isolate = choice === 'own'
    const base = current === undefined ? null : WorkspaceToggle.startingBookmark({ destination: current, isolated: isolate, defaultBookmark })
    move(base === null ? { isolate } : { isolate, base })
  }
  const segmentLabel = isolated ? t('workspaceSegmentOwn') : t('workspaceSegmentInPlace')
  const segmentDetail = isolated ? (bookmark ?? undefined) : undefined
  const segmentName =
    segmentDetail === undefined
      ? t('workspaceSegmentName', { label: t('workspaceSegmentLabel'), choice: segmentLabel })
      : t('workspaceSegmentNameFrom', { label: t('workspaceSegmentLabel'), choice: segmentLabel, bookmark: segmentDetail })

  return (
    // display: contents makes each chip an item of the native row, so the host chip can lead it.
    <TooltipProvider>
      <div className="dshx-root dshx:contents" aria-label={t('destination')}>
        <HostChipSlot localProjectPath={localProjectPath} />
        {toggle.busy ? (
          // Order 0 keeps it right after the native folder chip, which it stands in for until the switch lands.
          <span
            data-pending=""
            role="status"
            aria-label={(toggle.pending?.name ?? null) === null ? t('switchingDestination') : t('preparingOwnWorkspace')}
            // The folder name stays out of the chip (b:212a): the thread's workspace is a detail of the thread.
            data-workspace-name={toggle.pending?.name ?? undefined}
            className="dshx:inline-flex dshx:h-7 dshx:items-center dshx:gap-1.5 dshx:rounded-md dshx:bg-muted dshx:px-2 dshx:text-xs dshx:text-muted-foreground"
            style={{ order: 0 }}
          >
            <Spinner className="dshx:size-3.5" />
            {(toggle.pending?.name ?? null) === null ? t('switchingDestination') : t('preparingOwnWorkspace')}
          </span>
        ) : null}
        {isJj ? (
          // One run-row segment: where the thread edits files (own workspace / in place) and, for its own workspace, the
          // bookmark it starts from. Same toggle machine and Host calls as the former checkbox. No "share with a thread":
          // the plugin moves a blank thread out of another thread's workspace before its first send (client.tsx).
          <Popover
            open={segmentOpen || branchOpen}
            onOpenChange={open => {
              setSegmentOpen(open)
              if (!open) setBranchOpen(false)
            }}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    className={chip}
                    disabled={toggle.busy}
                    aria-label={segmentName}
                    data-run-segment="workspace"
                    // The composer's location chip names the working location only when it differs from this default.
                    data-location-default={isolated === isolateByDefault ? '' : undefined}
                  >
                    {isolated ? <GitBranchIcon className="dshx:size-3.5" /> : <FolderIcon className="dshx:size-3.5" />}
                    <span className="dshx:min-w-0 dshx:truncate">{segmentLabel}</span>
                    {/* The two spans are one flex row, so a real space only reaches textContent: rich-composer joins
                        segment text ("Own workspacefrom main" otherwise). */}
                    {segmentDetail === undefined ? null : ' '}
                    {segmentDetail === undefined ? null : (
                      <span className="dshx:min-w-0 dshx:truncate dshx:font-normal dshx:text-muted-foreground">
                        from <span className="dshx:font-mono! dshx:text-xs">{segmentDetail}</span>
                      </span>
                    )}
                    <ChevronDownIcon className="dshx:size-3 dshx:text-muted-foreground" />
                  </Button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent className="dshx:max-w-72">{t('workspaceSegmentTooltip')}</TooltipContent>
            </Tooltip>
            <PopoverContent align="start" className="dshx:w-80 dshx:max-w-[calc(100vw-1.5rem)] dshx:p-0">
              <Command>
                <CommandInput placeholder={t('workspaceSegmentSearch')} />
                <CommandList className="dshx:max-h-80">
                  <CommandEmpty>{t('noBookmarks')}</CommandEmpty>
                  <CommandGroup heading={t('workspaceSegmentLabel')}>
                    {(
                      [
                        ['own', t('workspaceSegmentOwn'), t('workspaceSegmentOwnHint')],
                        ['in-place', t('workspaceSegmentInPlace'), t('workspaceSegmentInPlaceHint')],
                      ] as const
                    ).map(([choice, label, hint]) => {
                      const selected = (choice === 'own') === isolated
                      return (
                        <CommandItem
                          aria-current={selected ? 'true' : undefined}
                          className="dshx:items-start"
                          key={choice}
                          keywords={[hint]}
                          onSelect={() => choose(choice)}
                          value={label}
                        >
                          <span className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-0.5">
                            <span className="dshx:font-medium">{label}</span>
                            <span className="dshx:text-xs dshx:text-muted-foreground">{hint}</span>
                          </span>
                          <span className={cn(MENU_CHECK_INDICATOR_CLASS, 'dshx:shrink-0 dshx:self-center')}>{selected ? <MenuCheckGlyph /> : null}</span>
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                  {(current?.bookmarks ?? []).length === 0 ? null : (
                    <>
                      <CommandSeparator />
                      <CommandGroup heading={t('workspaceSegmentStartFrom')}>
                        {(current?.bookmarks ?? []).map(name => (
                          <CommandItem
                            aria-current={isolated && name === bookmark ? 'true' : undefined}
                            key={name}
                            value={`bookmark ${name}`}
                            onSelect={() => {
                              setSegmentOpen(false)
                              setBranchOpen(false)
                              move({ isolate: true, base: name })
                            }}
                          >
                            <GitBranchIcon className="dshx:size-3.5 dshx:text-muted-foreground" />
                            <span className="dshx:flex-1 dshx:truncate dshx:font-mono! dshx:text-xs">{name}</span>
                            <span className={cn(MENU_CHECK_INDICATOR_CLASS, 'dshx:shrink-0 dshx:self-center')}>
                              {isolated && name === bookmark ? <MenuCheckGlyph /> : null}
                            </span>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </>
                  )}
                  {remoteBookmarks.length === 0 ? null : (
                    <>
                      <CommandSeparator />
                      <CommandGroup heading={t('workspaceSegmentStartFromRemote')}>
                        {remoteBookmarks.map(name => (
                          <CommandItem
                            aria-current={isolated && name === bookmark ? 'true' : undefined}
                            key={name}
                            value={`remote ${name}`}
                            keywords={[t('workspaceSegmentRemoteKeyword')]}
                            onSelect={() => {
                              setSegmentOpen(false)
                              setBranchOpen(false)
                              move({ isolate: true, base: name })
                            }}
                          >
                            <CloudDownloadIcon className="dshx:size-3.5 dshx:text-muted-foreground" />
                            <span className="dshx:flex-1 dshx:truncate dshx:font-mono! dshx:text-xs">{name}</span>
                            <span className={cn(MENU_CHECK_INDICATOR_CLASS, 'dshx:shrink-0 dshx:self-center')}>
                              {isolated && name === bookmark ? <MenuCheckGlyph /> : null}
                            </span>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </>
                  )}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        ) : current?.vcs === 'none' ? (
          <NotARepository
            t={t}
            path={localProjectPath}
            onEnabled={() => {
              // The repository cache and the destination both learned "no repository" a moment ago: drop the cached
              // location and ask again, so the segment becomes the real one without a reload.
              void queryClient.invalidateQueries({ queryKey: ['jj-integration', 'repositories'] })
              // The Host caches repository locations, so ask it for a fresh scan before asking again.
              const rescan = async (): Promise<void> => {
                try {
                  await runHostRequest({ timeoutMs: 120_000, request: signal => api.refreshRepositories({}, { signal }) })
                } catch {
                  // The segment refetches either way: a failed rescan still shows the next scan's answer.
                }
                for (const delay of [0, 750, 2_000]) setTimeout(() => void destination.refetch(), delay)
              }
              void rescan()
            }}
          />
        ) : null}
        {newThreadId !== null && destination.isError ? (
          <span role="alert" className="dshx:inline-flex dshx:items-center dshx:gap-1 dshx:text-xs dshx:text-destructive">
            {t('workspaceDestinationUnavailable')}
            <Button variant="link" size="sm" onClick={() => void destination.refetch()}>
              {t('retryDestination')}
            </Button>
          </span>
        ) : null}
        {/* An alert, so the composer's location chip opens its panel to show it (council round 16 C1). */}
        {toggle.error === null ? null : (
          <span role="alert" className="dshx:text-xs dshx:text-destructive">
            {toggle.error}
          </span>
        )}
        {toggle.error !== null && refusedPath !== undefined ? (
          <BookmarkConflictAction
            path={refusedPath}
            bookmark={lastMove.current?.base}
            refusal={toggle.error}
            t={t}
            onResolved={() => {
              void queryClient.invalidateQueries({ queryKey: ['jj-integration', 'destination', workspaceId ?? ''] })
              const again = lastMove.current
              if (again !== null) move(again)
            }}
          />
        ) : null}
      </div>
    </TooltipProvider>
  )
}
