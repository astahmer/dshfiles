/**
 * The Pull requests page: every GitHub pull request involving you, grouped
 * Authored / Review requested / Others, filtered by state, involvement, repository and search, with the selected one
 * open beside the list. Below the compact tier the list and the detail take the pane in turn.
 */
import { EmptyState, Page } from '@dshfiles/plugin-ui/components/page'
import { LoadError } from '@dshfiles/plugin-ui/components/load-error'
import { Combobox } from '@dshfiles/plugin-ui/components/ui/combobox'
import { SearchInput } from '@dshfiles/plugin-ui/components/ui/search-input'
import { Skeleton } from '@dshfiles/plugin-ui/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { TooltipProvider } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { useDebouncedValue } from '@dshfiles/plugin-ui/hooks/debounced-value'
import { createStoredValue } from '@dshfiles/plugin-ui/hooks/stored-value'
import { GitPullRequestIcon, RefreshCwIcon, TriangleAlertIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { errorMessage } from '@dshfiles/plugin-ui/query'
import { Schema } from 'effect'
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { PullRequestDetailPanel } from './detail.js'
import { PullRequestList, type SortKey } from './list-logic.js'
import { PullRequestGroups } from './list.js'
import { inboxStateSchema, involvementSchema, repositorySchema, type InboxInput, type InboxState, type Involvement } from './model.js'
import { useInbox, useRowStats } from './queries.js'

const filtersSchema = Schema.Struct({
  state: inboxStateSchema,
  involvement: involvementSchema,
  repo: Schema.Union([repositorySchema, Schema.Literal('')]),
  sort: Schema.Literals(['ready', 'updated']),
})
type Filters = typeof filtersSchema.Type

const DEFAULT_FILTERS: Filters = { state: 'open', involvement: 'all', repo: '', sort: 'ready' }

/** The list's last filters, restored when the page opens again. */
const storedFilters = createStoredValue({ key: 'dshfiles.pull-request-viewer.filters.v1', schema: filtersSchema, fallback: DEFAULT_FILTERS })

const STATE_OPTIONS: readonly { readonly value: InboxState; readonly label: string }[] = [
  { value: 'open', label: 'Open' },
  { value: 'closed', label: 'Closed' },
  { value: 'merged', label: 'Merged' },
  { value: 'all', label: 'All states' },
]
const SORT_OPTIONS: readonly { readonly value: SortKey; readonly label: string }[] = [
  { value: 'ready', label: 'Merge readiness' },
  { value: 'updated', label: 'Recently updated' },
]
const ALL_REPOSITORIES = '*'

const isState = (value: string): value is InboxState => STATE_OPTIONS.some(option => option.value === value)
const isSort = (value: string): value is SortKey => SORT_OPTIONS.some(option => option.value === value)
const isInvolvement = (value: string): value is Involvement => value === 'all' || value === 'reviewing' || value === 'authored'

const LoadingRows = (): JSX.Element => (
  <div className="dshx:flex dshx:flex-col dshx:gap-2 dshx:px-3" aria-label="Loading pull requests">
    {Array.from({ length: 7 }, (_, index) => (
      <div key={index} className="dshx:flex dshx:gap-2 dshx:py-1.5">
        <Skeleton className="dshx:size-4 dshx:rounded-full" />
        <div className="dshx:flex dshx:flex-1 dshx:flex-col dshx:gap-1.5">
          <Skeleton className="dshx:h-3.5 dshx:w-3/4" />
          <Skeleton className="dshx:h-2.5 dshx:w-1/3" />
        </div>
      </div>
    ))}
    <p className="dshx:text-xs dshx:text-muted-foreground">Loading pull requests…</p>
  </div>
)

const Banner = (props: { readonly children: ReactNode }): JSX.Element => (
  <p
    role="status"
    className="dshx:flex dshx:items-start dshx:gap-2 dshx:rounded-md dshx:border dshx:border-warning/40 dshx:bg-warning/10 dshx:px-3 dshx:py-2 dshx:text-xs"
  >
    <TriangleAlertIcon aria-hidden className="dshx:mt-px dshx:size-3.5 dshx:shrink-0 dshx:text-warning" />
    <span>{props.children}</span>
  </p>
)

export const PullRequestsPage = (props: { readonly refreshMinutes: number }): JSX.Element => {
  const filters = storedFilters.useValue()
  const update = (next: Partial<Filters>): void => void storedFilters.set({ ...filters, ...next })
  const [text, setText] = useState('')
  const query = useDebouncedValue({ value: text.trim(), delayMs: 400 })
  const input = useMemo(
    (): InboxInput => ({
      state: filters.state,
      involvement: filters.involvement,
      ...(filters.repo.length > 0 && { repo: filters.repo }),
      ...(query.length > 0 && { query }),
    }),
    [filters.state, filters.involvement, filters.repo, query],
  )
  const { query: inbox, refresh, refreshing } = useInbox(input, props.refreshMinutes)
  const data = inbox.data
  const items = useMemo(() => data?.items ?? [], [data])
  const urls = useMemo(() => items.map(item => item.url), [items])
  const stats = useRowStats(urls)
  const groups = useMemo(
    () => PullRequestList.groups({ items, viewer: data?.viewer ?? null, involvement: filters.involvement, sort: filters.sort, stats }),
    [items, data?.viewer, filters.involvement, filters.sort, stats],
  )
  const repositories = useMemo(() => {
    const listed = PullRequestList.repositories(items)
    return filters.repo.length > 0 && !listed.includes(filters.repo) ? [filters.repo, ...listed] : listed
  }, [items, filters.repo])
  const [selected, setSelected] = useState<string | null>(null)
  const filtered = query.length > 0 || filters.repo.length > 0 || filters.state !== 'open' || filters.involvement !== 'all'

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || selected === null || event.defaultPrevented) return
    event.preventDefault()
    setSelected(null)
  }

  const listBody = (): ReactNode => {
    if (inbox.isPending) return <LoadingRows />
    if (inbox.isError && data === undefined)
      return (
        <LoadError
          subject="Pull requests"
          error={inbox.error}
          sentence={errorMessage(inbox.error, 'Pull requests did not load.')}
          onRetry={() => void inbox.refetch()}
        />
      )
    if (data?.unavailable !== undefined)
      return (
        <EmptyState action={{ label: 'Retry', icon: <RefreshCwIcon aria-hidden />, onSelect: () => void refresh() }}>{data.unavailable.message}</EmptyState>
      )
    if (items.length === 0)
      return filtered ? (
        <EmptyState
          action={{
            label: 'Clear filters',
            onSelect: () => {
              setText('')
              storedFilters.set(DEFAULT_FILTERS)
            },
          }}
        >
          Nothing under these filters. Widen the state, involvement or repository filter, or clear the search.
        </EmptyState>
      ) : (
        <EmptyState action={{ label: 'Check again', icon: <RefreshCwIcon aria-hidden />, onSelect: () => void refresh() }}>
          No open pull requests involve you on GitHub.
        </EmptyState>
      )
    return (
      <div className="dshx:flex dshx:flex-col dshx:gap-3">
        <PullRequestGroups groups={groups} stats={stats} selected={selected} showRepo={filters.repo.length === 0} onSelect={setSelected} />
        {data?.truncated === true ? (
          <p className="dshx:px-3 dshx:text-xs dshx:text-muted-foreground">
            More pull requests match than the list shows. Narrow the search or pick a repository to find the rest.
          </p>
        ) : null}
      </div>
    )
  }

  return (
    <TooltipProvider>
      <Page
        heading="Pull requests"
        description="Every GitHub pull request you wrote, were asked to review, or take part in."
        mark={<GitPullRequestIcon />}
        markTone="land"
        {...(data !== undefined && data.unavailable === undefined && { count: items.length })}
        fill
        width="full"
        actions={[{ id: 'refresh', label: 'Refresh', icon: <RefreshCwIcon />, onSelect: () => void refresh(), pending: refreshing }]}
        onKeyDown={onKeyDown}
        data-pull-request-page
      >
        <div className="dshx:flex dshx:min-h-0 dshx:flex-1 dshx:flex-col dshx:gap-3">
          <div className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-2">
            <SearchInput
              aria-label="Search pull requests"
              placeholder="Search pull requests, or label:bug"
              value={text}
              onChange={event => setText(event.target.value)}
              className="dshx:min-w-48 dshx:flex-1 dshx:@max-pane-compact:min-w-0 dshx:@max-pane-compact:basis-full"
            />
            <ToggleGroup
              type="single"
              variant="quiet"
              aria-label="Involvement"
              value={filters.involvement}
              onValueChange={value => {
                if (isInvolvement(value)) update({ involvement: value })
              }}
            >
              <ToggleGroupItem value="all">All</ToggleGroupItem>
              <ToggleGroupItem value="reviewing">Reviewing</ToggleGroupItem>
              <ToggleGroupItem value="authored">Authored</ToggleGroupItem>
            </ToggleGroup>
            <div className="dshx:w-32">
              <Combobox
                label="State"
                value={filters.state}
                options={STATE_OPTIONS}
                onValueChange={value => {
                  if (isState(value)) update({ state: value })
                }}
              />
            </div>
            <div className="dshx:w-48 dshx:@max-pane-narrow:w-full">
              <Combobox
                label="Repository"
                value={filters.repo.length === 0 ? ALL_REPOSITORIES : filters.repo}
                options={[{ value: ALL_REPOSITORIES, label: 'All repositories' }, ...repositories.map(repo => ({ value: repo, label: repo }))]}
                searchPlaceholder="Search repositories"
                emptyLabel="No repository in this list"
                onValueChange={value => update({ repo: value === ALL_REPOSITORIES || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(value) ? '' : value })}
              />
            </div>
            <div className="dshx:w-40 dshx:@max-pane-narrow:w-full">
              <Combobox
                label="Sort"
                value={filters.sort}
                options={SORT_OPTIONS}
                onValueChange={value => {
                  if (isSort(value)) update({ sort: value })
                }}
              />
            </div>
          </div>
          {data !== undefined && inbox.isError ? (
            <Banner>{errorMessage(inbox.error, 'The last refresh failed.')} Showing the last pull requests loaded.</Banner>
          ) : null}
          {(data?.failures ?? []).map(failure => (
            <Banner key={failure}>{failure} Some pull requests may be missing.</Banner>
          ))}
          <div
            className={cn(
              'dshx:grid dshx:min-h-0 dshx:flex-1 dshx:gap-4',
              selected === null ? 'dshx:grid-cols-1' : 'dshx:grid-cols-[minmax(20rem,2fr)_3fr] dshx:@max-pane-compact:grid-cols-1',
            )}
          >
            <div
              className={cn(
                'dshx:min-h-0 dshx:min-w-0 dshx:overflow-y-auto',
                selected !== null && 'dshx:@max-pane-compact:hidden',
                inbox.isFetching && !inbox.isPending && 'dshx:opacity-80',
              )}
              aria-busy={inbox.isFetching}
            >
              {listBody()}
            </div>
            {selected === null ? null : (
              <div className="dshx:flex dshx:min-h-0 dshx:min-w-0 dshx:flex-col dshx:border-l dshx:border-border/60 dshx:pl-4 dshx:@max-pane-compact:border-l-0 dshx:@max-pane-compact:pl-0">
                <PullRequestDetailPanel key={selected} url={selected} context={{ kind: 'page', onClose: () => setSelected(null) }} />
              </div>
            )}
          </div>
        </div>
      </Page>
    </TooltipProvider>
  )
}
