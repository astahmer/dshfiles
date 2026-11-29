import { useApi } from '@dshfiles/dshx/client'
import { Page, type PageAction } from '@dshfiles/plugin-ui/components/page'
import { Badge } from '@dshfiles/plugin-ui/components/ui/badge'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '@dshfiles/plugin-ui/components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@dshfiles/plugin-ui/components/ui/popover'
import { Skeleton } from '@dshfiles/plugin-ui/components/ui/skeleton'
import { StatusDot } from '@dshfiles/plugin-ui/components/ui/status-dot'
import { Switch } from '@dshfiles/plugin-ui/components/ui/switch'
import { InfoIcon, LayoutListIcon, LockIcon, PuzzleIcon, RefreshCwIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { errorMessage, PluginQueryProvider, useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import { useMemo, useState } from 'react'
import { BUNDLE_CATEGORIES, bundleCategoryOf, type BundleCategoryId } from './bundle-categories.js'
import type { ShellTranslate } from './native/locales.js'
import type { PluginBundleOrigin } from './origin.js'
import { PLUGINS_QUERY_KEY } from './plugin-entry-card.js'
import { SegmentedFilter } from './segmented-filter.js'
import { DSHFILES_PLUGINS_SECTION_ID, SettingsGroups, type GroupedEntries } from './settings-groups.js'
import { pluginCounts } from './plugin-counts.js'
import { settingsShellApi, type PluginBundle, type PluginBundleChange } from './shell-api.js'

export { pluginCounts } from './plugin-counts.js'

const BUNDLES_QUERY_KEY = ['settings-shell', 'bundles'] as const

type BundleScopeFilter = 'dshfiles' | 'community' | 'all'
type BundleStatusFilter = 'all' | 'enabled' | 'disabled'

const resolveBundleText = (value: PluginBundle['title'], resolveLocaleText: (text: NonNullable<PluginBundle['title']>) => string): string =>
  value === null ? '' : resolveLocaleText(value)

export const bundleDisplayTitle = (
  bundle: Pick<PluginBundle, 'name' | 'title'>,
  resolveLocaleText: (text: NonNullable<PluginBundle['title']>) => string,
): string => {
  const resolved = resolveBundleText(bundle.title, resolveLocaleText).trim()
  if (resolved !== '' && resolved !== bundle.name) return resolved
  return SettingsGroups.humanizeId(bundle.name)
}

/** The manifest's description for people; a package.json description is a note between developers and never shows. */
export const bundleDisplayDescription = (
  bundle: Pick<PluginBundle, 'description'>,
  resolveLocaleText: (text: NonNullable<PluginBundle['description']>) => string,
): string => resolveBundleText(bundle.description, resolveLocaleText).trim()

/** The Settings entry a bundle's Settings button opens: its section's or its page's, else the one named for it. */
export const settingsEntryIdForBundle = (groups: readonly GroupedEntries[], bundle: Pick<PluginBundle, 'name' | 'rowIds'>): string | undefined => {
  const rowSet = new Set(bundle.rowIds)
  for (const group of groups) {
    for (const entry of group.entries) {
      if (entry.id === DSHFILES_PLUGINS_SECTION_ID) continue
      if (entry.bundleName === bundle.name) return entry.id
      if (entry.sectionId !== undefined && rowSet.has(entry.sectionId)) return entry.id
      // By its page id: a block of a task entry (Layout › Main tabs) opens that entry; a whole-entry page is the entry.
      const page = entry.pages.find(candidate => rowSet.has(candidate.ns))
      if (page !== undefined) return page.pageId
      if (entry.hiddenPages.some(candidate => rowSet.has(candidate.ns))) return entry.id
    }
  }
  return undefined
}

const matchesScope = (origin: PluginBundleOrigin, scope: BundleScopeFilter): boolean => {
  if (scope === 'all') return true
  return origin === scope
}

const changeVerdict = (change: PluginBundleChange, t: ShellTranslate): string | undefined => {
  if (change.application === 'overridden') return t('entryCard.overridden')
  if (change.application === 'failed') return t('entryCard.failed', { reason: change.error ?? '' })
  return undefined
}

export interface DshfilesPluginsViewProps {
  readonly bundles: readonly PluginBundle[]
  readonly loading: boolean
  readonly error: string | undefined
  readonly groups: readonly GroupedEntries[]
  readonly resolveLocaleText: (text: NonNullable<PluginBundle['title']>) => string
  readonly t: ShellTranslate
  readonly onRefresh: () => void
  readonly refreshing: boolean
  readonly onToggle: (name: string, enabled: boolean) => Promise<PluginBundleChange>
  readonly onOpenSettings: (entryId: string) => void
  readonly onOpenPluginManager?: (() => void) | undefined
  /**
   * `page`: the stage page, on the kit Page template (one h1, the count line, Open Plugins and Refresh as header
   * actions). `section`: inside Settings, which already titles it, so only the count line and the actions lead.
   */
  readonly layout?: 'page' | 'section'
}

/** Who ships it, its package id and version, and the package's own summary: for a person who needs the details. */
const BundleDetails = (props: {
  readonly bundle: PluginBundle
  readonly title: string
  readonly description: string
  readonly t: ShellTranslate
}): JSX.Element => (
  <Popover>
    <PopoverTrigger asChild>
      <Button
        aria-label={props.t('pluginsPage.details', { plugin: props.title })}
        className="dshx:shrink"
        data-plugin-details=""
        size="icon-sm"
        variant="ghost"
      >
        <InfoIcon aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="dshx-root dshx:flex dshx:w-80 dshx:flex-col dshx:gap-2 dshx:text-xs">
      <p className="dshx:m-0 dshx:text-sm dshx:font-medium">{props.title}</p>
      {props.description === '' ? null : <p className="dshx:m-0 dshx:text-muted-foreground">{props.description}</p>}
      <dl className="dshx:m-0 dshx:grid dshx:grid-cols-[auto_minmax(0,1fr)] dshx:gap-x-3 dshx:gap-y-1">
        <dt className="dshx:text-muted-foreground">{props.t('pluginsPage.package')}</dt>
        <dd className="dshx:m-0 dshx:font-mono dshx:break-all">{props.bundle.name}</dd>
        {props.bundle.version === null ? null : (
          <>
            <dt className="dshx:text-muted-foreground">{props.t('pluginsPage.version')}</dt>
            <dd className="dshx:m-0 dshx:tabular-nums">{props.bundle.version}</dd>
          </>
        )}
        {props.bundle.packageDescription === null || props.bundle.packageDescription === '' ? null : (
          <>
            <dt className="dshx:text-muted-foreground">{props.t('pluginsPage.packageNote')}</dt>
            <dd className="dshx:m-0">{props.bundle.packageDescription}</dd>
          </>
        )}
      </dl>
    </PopoverContent>
  </Popover>
)

export const DshfilesPluginsView = (props: DshfilesPluginsViewProps): JSX.Element => {
  const { t } = props
  const [scope, setScope] = useState<BundleScopeFilter>('dshfiles')
  const [status, setStatus] = useState<BundleStatusFilter>('all')
  const [query, setQuery] = useState('')
  const [pendingNames, setPendingNames] = useState<ReadonlySet<string>>(() => new Set())
  const [rowMessages, setRowMessages] = useState<ReadonlyMap<string, string>>(() => new Map())

  const scopeCounts = useMemo(() => {
    let dshfiles = 0
    let community = 0
    for (const bundle of props.bundles) {
      if (bundle.origin === 'dshfiles') dshfiles += 1
      else if (bundle.origin === 'community') community += 1
    }
    return { dshfiles, community, all: props.bundles.length }
  }, [props.bundles])

  const effectiveScope: BundleScopeFilter = scope === 'dshfiles' && scopeCounts.dshfiles === 0 && scopeCounts.all > 0 ? 'all' : scope

  const scopedBundles = useMemo(() => props.bundles.filter(bundle => matchesScope(bundle.origin, effectiveScope)), [props.bundles, effectiveScope])

  // The count covers every plugin, whichever source the list is narrowed to: the same number the Capabilities hub shows.
  const counts = useMemo(() => pluginCounts(props.bundles), [props.bundles])
  const pendingRestartCount = useMemo(() => props.bundles.filter(bundle => bundle.pendingRestart !== null).length, [props.bundles])

  const filteredBundles = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return scopedBundles.filter(bundle => {
      if (status === 'enabled' && !bundle.enabled) return false
      if (status === 'disabled' && bundle.enabled) return false
      if (needle === '') return true
      const title = bundleDisplayTitle(bundle, props.resolveLocaleText).toLowerCase()
      // The package description is not shown, but it still finds the plugin.
      const description = `${bundleDisplayDescription(bundle, props.resolveLocaleText)} ${bundle.packageDescription ?? ''}`.toLowerCase()
      return `${title} ${bundle.name.toLowerCase()} ${description}`.includes(needle)
    })
  }, [scopedBundles, status, query, props.resolveLocaleText])

  const settingsIds = useMemo(
    () => new Map(props.bundles.map(bundle => [bundle.name, settingsEntryIdForBundle(props.groups, bundle)])),
    [props.bundles, props.groups],
  )

  const grouped = useMemo(() => {
    const buckets = new Map<BundleCategoryId, PluginBundle[]>()
    for (const bundle of filteredBundles) {
      const category = bundleCategoryOf(bundle)
      const list = buckets.get(category) ?? []
      list.push(bundle)
      buckets.set(category, list)
    }
    return BUNDLE_CATEGORIES.flatMap(category => {
      const items = buckets.get(category.id)
      if (items === undefined || items.length === 0) return []
      return [
        {
          id: category.id,
          label: t(category.labelKey),
          items: items.toSorted((left, right) =>
            bundleDisplayTitle(left, props.resolveLocaleText).localeCompare(bundleDisplayTitle(right, props.resolveLocaleText)),
          ),
        },
      ]
    })
  }, [filteredBundles, props.resolveLocaleText, t])

  const toggle = async (bundle: PluginBundle, enabled: boolean): Promise<void> => {
    setPendingNames(current => new Set(current).add(bundle.name))
    setRowMessages(current => {
      const next = new Map(current)
      next.delete(bundle.name)
      return next
    })
    try {
      const result = await props.onToggle(bundle.name, enabled)
      const verdict = changeVerdict(result, t)
      if (verdict !== undefined) {
        setRowMessages(current => new Map(current).set(bundle.name, verdict))
      }
    } catch (caught) {
      setRowMessages(current => new Map(current).set(bundle.name, errorMessage(caught, t('entryCard.failed', { reason: '' }))))
    } finally {
      setPendingNames(current => {
        const next = new Set(current)
        next.delete(bundle.name)
        return next
      })
    }
  }

  // Until the bundles have loaded the counts are unknown, not zero (round ten: "0 of 0 plugins are on" over the
  // skeleton rows): the line says it is reading them, and the filters carry no numbers.
  const known = !props.loading && props.error === undefined
  const countLine = (
    <span className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2" data-plugins-count={known ? '' : 'loading'}>
      {known
        ? t('pluginsPage.countLine', { enabled: counts.enabled, total: counts.total })
        : t(props.loading ? 'pluginsPage.counting' : 'pluginsPage.countUnknown')}
      {pendingRestartCount > 0 && (
        <Badge data-plugins-pending-restart="" variant="warning">
          {t('pluginsPage.pendingRestart', { count: pendingRestartCount })}
        </Badge>
      )}
    </span>
  )
  const actions: readonly PageAction[] = [
    ...(props.onOpenPluginManager === undefined
      ? []
      : [{ id: 'open-plugins', label: t('pluginsPage.openManager'), icon: <PuzzleIcon aria-hidden="true" />, onSelect: props.onOpenPluginManager }]),
    { id: 'refresh', label: t('pluginsPage.refresh'), icon: <RefreshCwIcon aria-hidden="true" />, onSelect: props.onRefresh, pending: props.refreshing },
  ]
  const body = (
    <div className="dshx:@container dshx:flex dshx:flex-col dshx:gap-4" data-dshfiles-plugins-page="">
      {props.layout === 'page' ? null : (
        <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:justify-between dshx:gap-3" data-plugins-summary="">
          <p className="dshx:m-0 dshx:min-w-0 dshx:text-sm dshx:text-muted-foreground">{countLine}</p>
          <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2">
            {actions.map(action => (
              <Button disabled={action.pending === true} key={action.id} onClick={action.onSelect} size="sm" variant="outline">
                {action.id === 'refresh' ? (
                  <RefreshCwIcon aria-hidden="true" className={cn('dshx:size-3.5', props.refreshing && 'dshx:motion-safe:animate-spin')} />
                ) : (
                  action.icon
                )}
                {action.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2">
        <InputGroup className="dshx:h-8 dshx:min-w-[200px] dshx:flex-1">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={t('pluginsPage.searchPlaceholder')}
            autoComplete="off"
            onChange={event => setQuery(event.currentTarget.value)}
            placeholder={t('pluginsPage.searchPlaceholder')}
            spellCheck={false}
            type="text"
            value={query}
          />
          {query !== '' && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton aria-label={t('search.clear')} onClick={() => setQuery('')} size="icon-xs">
                <XIcon />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>

        <SegmentedFilter<BundleScopeFilter>
          label={t('pluginsPage.scopeLabel')}
          onChange={setScope}
          optionAttribute="data-plugins-scope"
          options={[
            { id: 'dshfiles', label: t('pluginsPage.scopeDshfiles'), count: known ? scopeCounts.dshfiles : undefined },
            ...(scopeCounts.community > 0
              ? [{ id: 'community' as const, label: t('pluginsPage.scopeCommunity'), count: known ? scopeCounts.community : undefined }]
              : []),
            { id: 'all', label: t('pluginsPage.scopeAll'), count: known ? scopeCounts.all : undefined },
          ]}
          value={effectiveScope}
        />

        <SegmentedFilter<BundleStatusFilter>
          label={t('pluginsPage.statusLabel')}
          onChange={setStatus}
          optionAttribute="data-plugins-status"
          options={[
            { id: 'all', label: t('pluginsPage.statusAll') },
            { id: 'enabled', label: t('pluginsPage.statusEnabled') },
            { id: 'disabled', label: t('pluginsPage.statusDisabled') },
          ]}
          value={status}
        />
      </div>

      {props.error !== undefined && (
        <div
          className="dshx:rounded-lg dshx:border dshx:border-destructive/40 dshx:bg-destructive/5 dshx:px-4 dshx:py-3 dshx:text-sm dshx:text-destructive"
          role="alert"
        >
          {props.error}
        </div>
      )}

      {props.loading && props.bundles.length === 0 && (
        <div className="dshx:flex dshx:flex-col dshx:gap-2">
          <Skeleton className="dshx:h-14 dshx:w-full dshx:rounded-lg" />
          <Skeleton className="dshx:h-14 dshx:w-full dshx:rounded-lg" />
          <Skeleton className="dshx:h-14 dshx:w-full dshx:rounded-lg" />
        </div>
      )}

      {!props.loading && props.error === undefined && grouped.length === 0 && (
        <div className="dshx:flex dshx:flex-col dshx:items-center dshx:gap-2 dshx:rounded-lg dshx:border dshx:border-dashed dshx:border-border dshx:px-6 dshx:py-10 dshx:text-center">
          <PuzzleIcon aria-hidden="true" className="dshx:size-5 dshx:text-muted-foreground" />
          <p className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">{t('pluginsPage.empty')}</p>
        </div>
      )}

      {grouped.map(section => {
        const sectionEnabled = section.items.filter(item => item.enabled).length
        return (
          <section aria-label={section.label} className="dshx:flex dshx:flex-col dshx:gap-2" data-plugins-category={section.id} key={section.id}>
            <div className="dshx:flex dshx:items-baseline dshx:justify-between dshx:px-1">
              <h3 className="dshx:m-0 dshx:text-xs dshx:font-medium dshx:text-muted-foreground">{section.label}</h3>
              <span className="dshx:text-2xs dshx:text-muted-foreground dshx:tabular-nums">
                {sectionEnabled}/{section.items.length}
              </span>
            </div>
            <div className="dshx:divide-y dshx:divide-border/70 dshx:overflow-hidden dshx:rounded-lg dshx:border dshx:border-border dshx:bg-card">
              {section.items.map(bundle => {
                const title = bundleDisplayTitle(bundle, props.resolveLocaleText)
                const description = bundleDisplayDescription(bundle, props.resolveLocaleText)
                const settingsId = settingsIds.get(bundle.name)
                const toggling = pendingNames.has(bundle.name)
                const message = rowMessages.get(bundle.name)
                const dotTone = bundle.pendingRestart !== null ? 'warning' : bundle.enabled ? 'success' : 'muted'
                return (
                  <div
                    className={cn('dshx:flex dshx:flex-col dshx:gap-1.5 dshx:px-4 dshx:py-3 dshx:hover:bg-accent/25', !bundle.enabled && 'dshx:opacity-80')}
                    data-dshfiles-bundle={bundle.name}
                    key={bundle.name}
                  >
                    <div className="dshx:flex dshx:items-center dshx:justify-between dshx:gap-3 dshx:@max-pane-narrow:flex-wrap">
                      <div className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:items-start dshx:gap-2.5">
                        <StatusDot className="dshx:mt-1.5" tone={dotTone} />
                        <div className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-0.5">
                          <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-1.5">
                            <span className="dshx:text-sm dshx:font-medium dshx:text-foreground">{title}</span>
                            {bundle.origin === 'dsh' && <Badge variant="secondary">{t('origin.dsh')}</Badge>}
                            {!bundle.installed && <Badge variant="danger">{t('pluginsPage.notInstalled')}</Badge>}
                            {bundle.readOnlyReason !== null && (
                              <Badge variant="muted">
                                <LockIcon aria-hidden="true" />
                                {t('pluginsPage.protected')}
                              </Badge>
                            )}
                            {bundle.pendingRestart !== null && (
                              <Badge data-pending-restart={bundle.pendingRestart} variant="warning">
                                {bundle.pendingRestart === 'enable' ? t('entryCard.startsAfterRestart') : t('entryCard.stopsAfterRestart')}
                              </Badge>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="dshx:flex dshx:shrink-0 dshx:items-center dshx:gap-2">
                        {settingsId !== undefined && (
                          <Button onClick={() => props.onOpenSettings(settingsId)} size="xs" variant="ghost">
                            <SlidersHorizontalIcon aria-hidden="true" />
                            <span className="dshx:@max-pane-narrow:sr-only">{t('pluginsPage.configure')}</span>
                          </Button>
                        )}
                        {/* The package id, version and the package's own summary live behind Details, not on every row.
                            Details sits beside the switch, so it lines up on every row whether or not a Settings button
                            leads it (round ten 10b: it jumped between x≈1066 and x≈1149). */}
                        <BundleDetails bundle={bundle} description={description} t={t} title={title} />
                        <Switch
                          aria-label={t('pluginsPage.toggle', { plugin: title })}
                          checked={bundle.enabled}
                          disabled={bundle.readOnlyReason !== null || toggling}
                          onCheckedChange={next => {
                            void toggle(bundle, next)
                          }}
                        />
                      </div>
                    </div>
                    {message !== undefined && (
                      <p className="dshx:m-0 dshx:pl-4 dshx:text-xs dshx:text-destructive" role="alert">
                        {message}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
  if (props.layout !== 'page') return body
  return (
    <Page
      actions={actions}
      description={countLine}
      heading={t('pluginsPage.nav')}
      mark={<LayoutListIcon />}
      markTone="settings"
      overflowLabel={t('pluginsPage.more')}
      scroll
      width="lane"
    >
      {body}
    </Page>
  )
}

interface DshfilesPluginsPageProps {
  readonly groups: readonly GroupedEntries[]
  readonly resolveLocaleText: (text: NonNullable<PluginBundle['title']>) => string
  readonly t: ShellTranslate
  readonly onOpenSettings: (entryId: string) => void
  readonly onOpenPluginManager?: (() => void) | undefined
  readonly layout?: 'page' | 'section'
}

const ConnectedDshfilesPluginsPage = (props: DshfilesPluginsPageProps): JSX.Element => {
  const api = useApi(settingsShellApi)
  const queryClient = useQueryClient()
  const bundlesQuery = useQuery({
    queryKey: BUNDLES_QUERY_KEY,
    queryFn: ({ signal }) => api.bundles({}, { signal }),
    staleTime: 30_000,
  })
  const toggleMutation = useMutation({
    mutationFn: (input: { readonly name: string; readonly enabled: boolean }) => api.setBundleEnabled(input),
    onSettled: async () => {
      await Promise.all([queryClient.invalidateQueries({ queryKey: BUNDLES_QUERY_KEY }), queryClient.invalidateQueries({ queryKey: PLUGINS_QUERY_KEY })])
    },
  })
  return (
    <DshfilesPluginsView
      bundles={bundlesQuery.data?.bundles ?? []}
      error={bundlesQuery.isError ? errorMessage(bundlesQuery.error, props.t('pluginsPage.loadError')) : undefined}
      groups={props.groups}
      layout={props.layout ?? 'section'}
      loading={bundlesQuery.isLoading}
      onOpenPluginManager={props.onOpenPluginManager}
      onOpenSettings={props.onOpenSettings}
      onRefresh={() => {
        void bundlesQuery.refetch()
      }}
      onToggle={(name, enabled) => toggleMutation.mutateAsync({ name, enabled })}
      refreshing={bundlesQuery.isFetching}
      resolveLocaleText={props.resolveLocaleText}
      t={props.t}
    />
  )
}

export const DshfilesPluginsPage = (props: DshfilesPluginsPageProps): JSX.Element => (
  <PluginQueryProvider>
    <ConnectedDshfilesPluginsPage {...props} />
  </PluginQueryProvider>
)

/** The card DSH core's Plugins manager lists first: a pointer to Plugins by category, not a copy of it. */
export const PluginListLauncher = (props: { readonly view: 'summary' | 'page'; readonly t: ShellTranslate; readonly onOpen: () => void }): JSX.Element => {
  if (props.view === 'summary') return <span>{props.t('pluginsPage.launcherSummary')}</span>
  return (
    <section className="dshx-root dshx:flex dshx:flex-col dshx:items-start dshx:gap-3" data-plugin-list-launcher="">
      <p className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">{props.t('pluginsPage.subtitle')}</p>
      <Button onClick={props.onOpen} size="sm">
        <PuzzleIcon aria-hidden="true" className="dshx:size-3.5" />
        {props.t('pluginsPage.openView')}
      </Button>
    </section>
  )
}
