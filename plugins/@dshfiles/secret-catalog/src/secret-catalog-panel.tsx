import type { IWorkspaces, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Alert, AlertDescription } from '@dshfiles/plugin-ui/components/ui/alert'
import { Page } from '@dshfiles/plugin-ui/components/page'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { SearchInput } from '@dshfiles/plugin-ui/components/ui/search-input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dshfiles/plugin-ui/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { ChevronDownIcon, FolderOpenIcon, PlusIcon, RefreshCwIcon, SlidersHorizontalIcon, XIcon } from '@dshfiles/plugin-ui/icons'
import { useApi, useSettings } from '@dshfiles/dshx/client'
import { jjIntegrationApi } from '@dshfiles/jj-integration/api'
import type { KeyboardEvent } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ProjectFolderPicker, type DirectoryPickerPort, type ProjectFolderSelection, type RegisteredProject } from '@dshfiles/workspace-folder-picker/picker'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import { SecretMutationDialog } from './secret-mutation-dialog.js'
import { SecretMutationForm, type SecretCreateForm, type SecretMutationScope, type SecretRemoveTarget, type SecretUpdateForm } from './secret-mutation-form.js'
import { SecretCatalogRules, type SecretScopeFilter } from './secret-catalog-model.js'
import { secretCatalogSettings } from './settings.js'
import { secretCatalogApi } from './api.js'
import type { SecretCatalogTranslate } from './locales.js'
import type { SecretMetadata } from './secret-metadata.js'
import { SecretCatalogTable, type RevealedSecret, type SecretRowActions } from './secret-catalog-table.js'
import { SecretQuickAddRow } from './secret-quick-add-row.js'
import { useSecretReveal } from './use-secret-reveal.js'
import { CatalogNavigation } from './catalog-navigation.js'
import { referenceStatusKey } from './secret-reference-repair.js'
import { InlineCode } from './inline-code.js'
import { PanelGlyph } from './panel-glyph.js'

interface SecretCatalogPanelProps {
  readonly directoryPicker: DirectoryPickerPort
  readonly workspaces: IWorkspaces
  readonly registerWorkspace: (canonicalPath: string) => Promise<RegisteredProject>
  readonly t: SecretCatalogTranslate
}

const scopes: readonly SecretScopeFilter[] = ['all', 'project', 'global', 'local']
const emptySecretRows: readonly SecretMetadata[] = []

const noopSubscribe = (): (() => void) => () => {}

// One shared value: useSyncExternalStore requires a stable snapshot while no Workspace list is available.
const emptyWorkspaceSnapshot: WorkspaceSnapshot = { items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'pending', error: null }
const readEmptyWorkspaceSnapshot = (): WorkspaceSnapshot => emptyWorkspaceSnapshot

const scopeLabelKeys = {
  all: 'scopeAll',
  project: 'scopeProject',
  global: 'scopeGlobal',
  local: 'scopeLocal',
} satisfies Record<SecretScopeFilter, Parameters<SecretCatalogTranslate>[0]>

const focusRowFromKey = (event: KeyboardEvent<HTMLDivElement>): void => {
  if (!(event.target instanceof HTMLElement) || event.target.closest('input, textarea') !== null) return
  const row = event.target.closest('tbody tr')
  const rows = [...event.currentTarget.querySelectorAll('tbody tr')]
  if (row === null) return
  const next = SecretCatalogRules.nextRowIndex(rows.indexOf(row), event.key, rows.length)
  if (next === null) return
  const target = rows[next]?.querySelector('button:not(:disabled)')
  if (!(target instanceof HTMLElement)) return
  event.preventDefault()
  target.focus()
}

const secretListQueryKey = (cwd: string | null): readonly ['secret-catalog', 'list', string | null] => ['secret-catalog', 'list', cwd]
const secretMachineQueryKey = ['secret-catalog', 'machine'] as const

type ActiveDialog = { readonly mode: 'create' } | { readonly mode: 'edit' | 'remove'; readonly row: SecretMetadata }
type SecretCopyVariables = {
  readonly rowId: string
  readonly alias: string
  readonly cwd: string | null
  readonly scope: SecretMutationScope
  readonly environment: SecretMetadata['environment']
}

const mutationScopeFor = (row: SecretMetadata): SecretMutationScope | null => {
  if (row.scope === 'global' || row.scope === 'project' || row.scope === 'local') return row.scope
  return null
}

export const SecretCatalogPanel = (props: SecretCatalogPanelProps): JSX.Element => {
  const api = useApi(secretCatalogApi)
  const jjApi = useApi(jjIntegrationApi)
  const t = props.t
  const settings = useSettings(secretCatalogSettings)
  const revealMs = (settings.value?.revealSeconds ?? 15) * 1000
  const hideOnBlur = settings.value?.hideOnBlur ?? true
  const noticeMs = (settings.value?.noticeSeconds ?? 4) * 1000
  const defaultEnvironment = settings.value?.defaultEnvironment ?? 'prod'
  const configuredScope = settings.value?.defaultScope
  const appliedDefaultScope = useRef(false)
  const [revealSnapshot, sendReveal] = useSecretReveal(api)
  // The store is read here, at render, so a slot that mounts later still sees
  // the live list rather than whatever existed while setup was running.
  // `getSnapshot` reads the model's own cache, so it has to keep its receiver:
  // passed bare it runs with an undefined `this` and throws.
  const workspaceSource = props.workspaces?.list
  const subscribe = workspaceSource === undefined ? noopSubscribe : workspaceSource.subscribe.bind(workspaceSource)
  const getSnapshot = workspaceSource === undefined ? readEmptyWorkspaceSnapshot : (): WorkspaceSnapshot => workspaceSource.getSnapshot()
  const workspaceSnapshot = useSyncExternalStore(subscribe, getSnapshot, readEmptyWorkspaceSnapshot)
  const [selection, setSelection] = useState<ProjectFolderSelection | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [scope, setScope] = useState<SecretScopeFilter>('all')
  const [search, setSearch] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [dialog, setDialog] = useState<ActiveDialog | null>(null)
  const [draftIds, setDraftIds] = useState<readonly number[]>([])
  const nextDraftId = useRef(0)
  const revealedEntry = revealSnapshot.context.revealed
  const revealed = useMemo<RevealedSecret | null>(
    () => (revealedEntry === null ? null : { id: revealedEntry.rowId, value: revealedEntry.value }),
    [revealedEntry],
  )
  const queryClient = useQueryClient()
  const workspaceIds = useMemo(() => workspaceSnapshot.items.map(workspace => workspace.workspaceId).sort(), [workspaceSnapshot])
  // The Host splits projects from thread workspaces and drops registrations whose folder is gone, as the New thread picker does.
  const registeredProjects = useQuery({
    queryKey: ['secret-catalog', 'registered-projects', workspaceIds],
    enabled: pickerOpen && workspaceIds.length > 0,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => jjApi.projects({}, { signal }),
  })
  const cwd = selection?.canonicalPath ?? null
  const projects: readonly RegisteredProject[] = useMemo(
    () => [
      ...(registeredProjects.data?.projects ?? []).map(project => ({ workspaceId: project.workspaceId, title: project.title, canonicalPath: project.path })),
      ...(registeredProjects.data?.workspaces ?? []).map(workspace => ({
        workspaceId: workspace.workspaceId,
        title: workspace.title,
        canonicalPath: workspace.path,
        isJjWorkspace: true,
      })),
    ],
    [registeredProjects.data],
  )

  const clearRevealed = useCallback((): void => sendReveal({ type: 'hide' }), [sendReveal])
  const copyMutation = useMutation({
    mutationFn: (input: SecretCopyVariables) => api.copy({ alias: input.alias, cwd: input.cwd, scope: input.scope, environment: input.environment }),
    onMutate: () => {
      clearRevealed()
      setNotice(null)
    },
    onSuccess: (_result, input) => setNotice(t('copied', { alias: input.alias })),
  })
  const copySecret = copyMutation.mutate
  const copyPending = copyMutation.isPending
  const copyReset = copyMutation.reset
  const resetCopyMutation = useCallback((): void => {
    if (!copyPending) copyReset()
  }, [copyPending, copyReset])

  const listQuery = useQuery({
    queryKey: secretListQueryKey(cwd),
    queryFn: ({ signal }) => api.list({ cwd }, { signal }),
    placeholderData: keepPreviousData,
  })
  const machineQuery = useQuery({
    queryKey: secretMachineQueryKey,
    queryFn: ({ signal }) => api.machine({}, { signal }),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  })
  const rows = listQuery.data ?? emptySecretRows
  const loading = listQuery.isFetching
  const listFailed = listQuery.isError && !listQuery.isFetching
  const showCatalog = !(listFailed && rows.length === 0)
  const loadError = listFailed ? t('loadFailed') : null
  const error = copyMutation.isError ? t('copyFailed') : revealSnapshot.matches('failed') ? t('revealFailed') : loadError
  const machineName = machineQuery.data?.name ?? null

  const focusRequest = useSyncExternalStore(CatalogNavigation.subscribe, CatalogNavigation.focus, CatalogNavigation.focus)
  useEffect(() => {
    if (focusRequest === null) return
    const claimed = CatalogNavigation.claim()
    if (claimed === null) return
    appliedDefaultScope.current = true
    setScope('all')
    setSearch(claimed.alias)
  }, [focusRequest])

  useEffect(() => {
    if (appliedDefaultScope.current || configuredScope === undefined) return
    appliedDefaultScope.current = true
    setScope(configuredScope)
  }, [configuredScope])

  useEffect(() => {
    if (notice === null || noticeMs === 0) return
    const timer = setTimeout(() => setNotice(null), noticeMs)
    return () => clearTimeout(timer)
  }, [notice, noticeMs])

  useEffect(() => {
    if (!hideOnBlur) return
    const clearOnHidden = (): void => {
      if (document.visibilityState === 'hidden') clearRevealed()
    }
    window.addEventListener('blur', clearRevealed)
    document.addEventListener('visibilitychange', clearOnHidden)
    return () => {
      window.removeEventListener('blur', clearRevealed)
      document.removeEventListener('visibilitychange', clearOnHidden)
    }
  }, [clearRevealed, hideOnBlur])

  const filteredRows = useMemo(() => SecretCatalogRules.filterSecretMetadata(rows, scope, search), [rows, scope, search])
  const canActOnRow = useMemo(() => SecretCatalogRules.createSecretActionPolicy(rows, cwd !== null), [rows, cwd])

  const onReveal = useCallback(
    (row: SecretMetadata): void => {
      if (!canActOnRow(row)) return
      const rowScope = mutationScopeFor(row)
      if (rowScope === null) return
      resetCopyMutation()
      sendReveal({
        type: 'toggle',
        rowId: row.id,
        payload: { alias: row.alias, cwd, scope: rowScope, environment: row.environment },
        revealMs,
      })
    },
    [canActOnRow, cwd, resetCopyMutation, revealMs, sendReveal],
  )

  const onCopy = useCallback(
    (row: SecretMetadata): void => {
      if (copyPending || !canActOnRow(row)) return
      const rowScope = mutationScopeFor(row)
      if (rowScope === null) return
      copySecret({ rowId: row.id, alias: row.alias, cwd, scope: rowScope, environment: row.environment })
    },
    [canActOnRow, copyPending, copySecret, cwd],
  )

  const afterMutation = async (message: string): Promise<void> => {
    setNotice(message)
    setDialog(null)
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['secret-catalog', 'list'] }),
      queryClient.invalidateQueries({ queryKey: referenceStatusKey }),
    ])
  }
  const createMutation = useMutation({
    mutationFn: (input: SecretCreateForm) => api.create({ ...input, cwd }),
    onMutate: clearRevealed,
    onSuccess: (_result, input) => afterMutation(t('added', { alias: input.alias })),
  })
  const updateMutation = useMutation({
    mutationFn: (input: SecretUpdateForm) => api.update({ ...input, cwd }),
    onMutate: clearRevealed,
    onSuccess: (_result, input) => afterMutation(t('updated', { alias: input.alias })),
  })
  const removeMutation = useMutation({
    mutationFn: async (input: { readonly target: SecretRemoveTarget; readonly row: SecretMetadata; readonly scope: SecretMutationScope }): Promise<void> => {
      if (input.target === 'alias') await api.removeAlias({ alias: input.row.alias, cwd, scope: input.scope })
      if (input.target === 'vault-item') await api.deleteItem({ alias: input.row.alias, cwd, scope: input.scope, environment: input.row.environment })
    },
    onMutate: clearRevealed,
    onSuccess: (_result, input) =>
      afterMutation(input.target === 'alias' ? t('removedAlias', { alias: input.row.alias }) : t('deletedItem', { alias: input.row.alias })),
  })
  const mutationPending = createMutation.isPending || updateMutation.isPending || removeMutation.isPending
  let mutationError: string | null = null
  if (createMutation.isError) mutationError = t('addFailed')
  else if (updateMutation.isError) mutationError = t('updateFailed')
  else if (removeMutation.isError) mutationError = removeMutation.variables.target === 'alias' ? t('removeAliasFailed') : t('deleteItemFailed')
  const resetMutations = (): void => {
    createMutation.reset()
    updateMutation.reset()
    removeMutation.reset()
    resetCopyMutation()
  }

  const onRemove = (target: SecretRemoveTarget, row: SecretMetadata): void => {
    const rowScope = mutationScopeFor(row)
    if (rowScope === null || !canActOnRow(row)) return
    removeMutation.mutate({ target, row, scope: rowScope })
  }

  const displayedMachineName = machineName ?? t('currentHost')
  const createScope = SecretMutationForm.defaultCreateScope({ filter: scope, hasProjectFolder: cwd !== null })

  const addDraft = (): void => {
    nextDraftId.current += 1
    const id = nextDraftId.current
    setDraftIds(current => [...current, id])
  }
  const removeDraft = (id: number): void => setDraftIds(current => current.filter(candidate => candidate !== id))
  const createFromDraft = async (input: SecretCreateForm): Promise<void> => {
    clearRevealed()
    await api.create({ ...input, cwd })
  }
  const onDraftSaved = async (id: number, alias: string): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['secret-catalog', 'list'] }),
      queryClient.invalidateQueries({ queryKey: referenceStatusKey }),
    ])
    removeDraft(id)
    setNotice(t('added', { alias }))
  }

  const openDialog = (next: ActiveDialog): void => {
    clearRevealed()
    resetMutations()
    setDialog(next)
  }

  const selectFolder = (next: ProjectFolderSelection): void => {
    clearRevealed()
    resetCopyMutation()
    setSelection(next)
    setPickerOpen(false)
  }

  /**
   * The row actions keep one identity until a field a row renders changes. A keystroke only narrows the visible rows,
   * so the table's context value stays put and the cells that did not change are not re-rendered.
   */
  const rowActionHandlers = useRef({ onReveal, onCopy, openDialog })
  rowActionHandlers.current = { onReveal, onCopy, openDialog }
  const rowActions = useMemo<SecretRowActions>(() => {
    const busyRowId = copyPending ? (copyMutation.variables?.rowId ?? null) : null
    const loadingRowId = revealSnapshot.matches('loading') ? (revealSnapshot.context.request?.rowId ?? null) : null
    return {
      t,
      revealed,
      canActOnRow,
      isRowBusy: row => (busyRowId !== null && copyMutation.variables?.cwd === cwd && busyRowId === row.id) || loadingRowId === row.id,
      copyPending,
      isRevealing: row => loadingRowId === row.id,
      onReveal: row => void rowActionHandlers.current.onReveal(row),
      onRevealedBlur: () => {
        if (hideOnBlur) clearRevealed()
      },
      onHide: clearRevealed,
      onCopy: row => rowActionHandlers.current.onCopy(row),
      onEdit: row => rowActionHandlers.current.openDialog({ mode: 'edit', row }),
      onRemove: row => rowActionHandlers.current.openDialog({ mode: 'remove', row }),
    }
  }, [t, revealed, canActOnRow, copyPending, copyMutation.variables, cwd, revealSnapshot, hideOnBlur, clearRevealed])

  return (
    <TooltipProvider>
      <main className="dshx-root dshx:flex dshx:h-full dshx:min-h-0 dshx:flex-col dshx:overflow-hidden dshx:bg-background">
        <Page
          mark={<PanelGlyph />}
          markTone="settings"
          heading={t('title')}
          description={t('subtitle')}
          {...(showCatalog ? { count: rows.length } : {})}
          // While the list failed, the alert's Retry is the one way back: no second verb for the same action.
          actions={
            listFailed
              ? []
              : [
                  {
                    id: 'refresh',
                    label: t('refresh'),
                    icon: <RefreshCwIcon aria-hidden className={loading ? 'dshx:animate-spin' : undefined} />,
                    disabled: loading,
                    onSelect: () => {
                      clearRevealed()
                      resetCopyMutation()
                      void listQuery.refetch()
                    },
                  },
                ]
          }
          fill
          bodyClassName="dshx:gap-3"
        >
          {/* Filters over a list that did not load filter nothing: they wait for the list. */}
          {listFailed ? null : (
            <section aria-label={t('catalogFilters')} className="dshx:flex dshx:shrink-0 dshx:flex-wrap dshx:items-center dshx:gap-2">
              <Select disabled value={displayedMachineName}>
                <SelectTrigger aria-label={t('machineSelectorHint')} className="dshx:w-56 dshx:@max-pane-narrow:w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={displayedMachineName}>{displayedMachineName}</SelectItem>
                </SelectContent>
              </Select>
              <Button
                className="dshx:min-w-48 dshx:flex-1 dshx:justify-start dshx:@max-pane-narrow:min-w-0 dshx:@max-pane-narrow:basis-full dshx:bg-muted/50 dshx:font-normal"
                onClick={() => setPickerOpen(true)}
                type="button"
                variant="outline"
              >
                <FolderOpenIcon aria-hidden className="dshx:text-muted-foreground" />
                {selection === null ? (
                  <span className="dshx:text-muted-foreground">{t('chooseProjectFolder')}</span>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="dshx:truncate">{selection.title}</span>
                    </TooltipTrigger>
                    <TooltipContent>{selection.canonicalPath}</TooltipContent>
                  </Tooltip>
                )}
              </Button>
              <ToggleGroup
                aria-label={t('secretScope')}
                onValueChange={value => {
                  const next = scopes.find(candidate => candidate === value)
                  if (next === undefined) return
                  clearRevealed()
                  setScope(next)
                }}
                size="sm"
                type="single"
                value={scope}
              >
                {scopes.map(value => (
                  <ToggleGroupItem className="dshx:capitalize" key={value} value={value}>
                    {t(scopeLabelKeys[value])}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </section>
          )}
          <div className="dshx:flex dshx:shrink-0 dshx:flex-col dshx:gap-3">
            {cwd === null && !listFailed && (
              <p role="status" className="dshx:text-xs dshx:text-muted-foreground">
                {t('globalOnlyNotice')}
              </p>
            )}
            {listFailed ? null : (
              <SearchInput
                className="dshx:h-9 dshx:bg-muted/50"
                aria-label={t('filterAliases')}
                onChange={event => {
                  clearRevealed()
                  setSearch(event.currentTarget.value)
                }}
                placeholder={t('filterPlaceholder')}
                value={search}
              />
            )}
            {error !== null && (
              <Alert className="dshx:pr-24" variant="destructive">
                <AlertDescription>
                  <span>
                    <InlineCode text={error} />
                  </span>
                </AlertDescription>
                {listFailed && !copyMutation.isError && (
                  <Button
                    className="dshx:absolute dshx:top-1/2 dshx:right-2 dshx:-translate-y-1/2"
                    disabled={loading}
                    onClick={() => void listQuery.refetch()}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    {t('retry')}
                  </Button>
                )}
              </Alert>
            )}
            {notice !== null && (
              <Alert className="dshx:pr-10" role="status" variant="success">
                <AlertDescription>{notice}</AlertDescription>
                <Button
                  aria-label={t('dismissNotice')}
                  className="dshx:absolute dshx:top-1.5 dshx:right-1.5"
                  onClick={() => setNotice(null)}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <XIcon aria-hidden />
                </Button>
              </Alert>
            )}
          </div>
          {showCatalog ? (
            <div className="dshx:min-h-0 dshx:flex-1 dshx:overflow-auto" onKeyDown={focusRowFromKey}>
              <SecretCatalogTable
                actions={rowActions}
                append={
                  draftIds.length === 0
                    ? undefined
                    : draftIds.map(id => (
                        <SecretQuickAddRow
                          create={createFromDraft}
                          environment={defaultEnvironment}
                          hasProjectFolder={cwd !== null}
                          key={id}
                          onDiscard={() => removeDraft(id)}
                          onSaved={alias => onDraftSaved(id, alias)}
                          rows={rows}
                          scope={createScope}
                          t={t}
                        />
                      ))
                }
                hasAnyRows={rows.length > 0}
                loading={loading}
                rows={filteredRows}
              />
              <div className="dshx:mt-3 dshx:inline-flex dshx:rounded-md dshx:shadow-xs">
                <Button
                  className="dshx:rounded-r-none dshx:shadow-none"
                  disabled={loading && rows.length === 0}
                  onClick={addDraft}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <PlusIcon aria-hidden />
                  {t('addSecret')}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      aria-label={t('moreWaysToAdd')}
                      className="dshx:rounded-l-none dshx:border-l-0 dshx:shadow-none"
                      size="icon-sm"
                      type="button"
                      variant="outline"
                    >
                      <ChevronDownIcon aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="dshx-root">
                    <DropdownMenuItem onSelect={() => openDialog({ mode: 'create' })}>
                      <SlidersHorizontalIcon aria-hidden />
                      {t('addWithDetails')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          ) : null}
        </Page>
        {pickerOpen && (
          <ProjectFolderPicker
            directoryPicker={props.directoryPicker}
            machineName={displayedMachineName}
            onClose={() => setPickerOpen(false)}
            onRegisterWorkspace={async canonicalPath => {
              const workspace = await props.registerWorkspace(canonicalPath)
              return { workspaceId: workspace.workspaceId, title: workspace.title, canonicalPath: workspace.canonicalPath }
            }}
            onSelect={selectFolder}
            projects={projects}
            heading={t('chooseProjectFolderTitle')}
          />
        )}
        {dialog !== null && (
          <SecretMutationDialog
            error={mutationError}
            hasProjectFolder={cwd !== null}
            defaultEnvironment={defaultEnvironment}
            initialCreateScope={createScope}
            mode={dialog.mode}
            onClose={() => {
              setDialog(null)
              resetMutations()
            }}
            onCreate={input => createMutation.mutate(input)}
            onRemove={onRemove}
            onUpdate={input => updateMutation.mutate(input)}
            pending={mutationPending}
            row={'row' in dialog ? dialog.row : undefined}
            rows={rows}
            t={t}
          />
        )}
      </main>
    </TooltipProvider>
  )
}
