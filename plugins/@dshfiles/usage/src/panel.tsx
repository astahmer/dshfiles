import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Input } from '@dshfiles/plugin-ui/components/ui/input'
import { Alert, AlertDescription } from '@dshfiles/plugin-ui/components/ui/alert'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { Page } from '@dshfiles/plugin-ui/components/page'
import { Popover, PopoverContent, PopoverTrigger } from '@dshfiles/plugin-ui/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dshfiles/plugin-ui/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@dshfiles/plugin-ui/components/ui/tabs'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { useWorkbenchScopeKey } from '@dshfiles/workbench/panel-occurrence'
import { CalendarIcon, ChevronDownIcon } from '@dshfiles/plugin-ui/icons'
import { runHostRequest } from '@dshfiles/plugin-ui/lib/host-request'
import { errorMessage, useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import { useApi } from '@dshfiles/dshx/client'
import { relativeTime } from '@deepseek-ai/dsh-client-ui-primitives'
import { Option } from 'effect'
import * as Schema from 'effect/Schema'
import { useState, useSyncExternalStore } from 'react'
import { purposeSchema, usageApi, type ChartQuery } from './api.js'
import { UsageCharts } from './charts.js'
import { USAGE_PAGE_DESCRIPTION, indexedLogsLabel } from './page-copy.js'
import { reindexAction } from './reindex-action.js'
import { UsageGlyph } from './usage-glyph.js'
import { UsageFoldModel, type RequestPurpose } from './fold.js'
import { UsageFormattingModel, type OpenThread } from './format.js'
import { RequestLog } from './request-log.js'
import { UsageToolsTab } from './tools-tab.js'
import { UsageQuota } from './quota-tab.js'
import { panelState, PRESETS, USAGE_TABS, type Preferences } from './panel-state.js'

export { UsageTabs } from './panel-state.js'

/** Four range presets; Custom opens its own date popover, so range, granularity, grouping and purpose fit one row. */
const PRESET_OPTIONS: readonly { readonly value: Exclude<(typeof PRESETS)[number], 'custom'>; readonly label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 d' },
  { value: '30d', label: '30 d' },
  { value: '365d', label: '1 y' },
]

const GROUP_BY_OPTIONS: readonly { readonly value: ChartQuery['groupBy']; readonly label: string }[] = [
  { value: 'model', label: 'Model' },
  { value: 'provider', label: 'Provider / account' },
  { value: 'project', label: 'Project' },
  { value: 'purpose', label: 'Purpose' },
]

const formatShortDay = (at: number): string => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

const BUCKETS = ['hour', 'day'] as const
const BUCKET_LABELS = { hour: 'Hourly', day: 'Daily' } satisfies Record<(typeof BUCKETS)[number], string>

/** The page's sections: underline tabs, so the range control below is the page's one segmented track. */
const USAGE_TAB_ITEMS: readonly { readonly value: Preferences['tab']; readonly label: string }[] = [
  { value: 'charts', label: 'Overview' },
  { value: 'quota', label: 'Quota' },
  { value: 'log', label: 'Requests' },
  { value: 'activity', label: 'Tools' },
]

type UsageDateRange = { readonly from: number; readonly to: number }

const startOfDay = (at: number): number => {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

const moveDays = (at: number, days: number): number => {
  const date = new Date(at)
  date.setDate(date.getDate() + days)
  return date.getTime()
}

const dateInputValue = (at: number): string => {
  const date = new Date(at)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const parseDateInput = (value: string): number | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return match === null ? null : new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime()
}

/** A half-open `[from, to)` range in ms; it snaps to day boundaries, so query keys stay stable between renders. */
const rangeOf = (preferences: Preferences, now: number): UsageDateRange => {
  const today = startOfDay(now)
  const tomorrow = moveDays(today, 1)
  if (preferences.preset === 'today') return { from: today, to: tomorrow }
  if (preferences.preset === '30d') return { from: moveDays(today, -29), to: tomorrow }
  if (preferences.preset === '365d') return { from: moveDays(today, -364), to: tomorrow }
  if (preferences.preset === 'custom') {
    const from = parseDateInput(preferences.customFrom) ?? moveDays(today, -6)
    const to = moveDays(parseDateInput(preferences.customTo) ?? today, 1)
    return to > from ? { from, to } : { from: moveDays(to, -1), to }
  }
  return { from: moveDays(today, -6), to: tomorrow }
}

const statusKey = ['dshfiles-usage', 'status'] as const

export const UsagePanel = (props: { readonly openThread: OpenThread; readonly panelId?: string }): JSX.Element => {
  const state = panelState(props.panelId, useWorkbenchScopeKey())
  const storedPreferences = state.preferences
  const api = useApi(usageApi)
  const queryClient = useQueryClient()
  const preferences = storedPreferences.useValue()
  const update = (patch: Partial<Preferences>): void => {
    storedPreferences.set({ ...storedPreferences.get(), ...patch })
  }
  const [logSearch, setLogSearch] = useState('')
  const [customOpen, setCustomOpen] = useState(false)
  const thread = useSyncExternalStore(state.subscribe, state.thread, state.thread)
  const [mountedAt] = useState(() => Date.now())

  const statusQuery = useQuery({
    queryKey: statusKey,
    queryFn: ({ signal }) => runHostRequest({ signal, request: hostSignal => api.status({}, { signal: hostSignal }) }),
    refetchInterval: 15_000,
  })
  const refresh = useMutation({
    mutationFn: () => runHostRequest({ request: hostSignal => api.refresh({}, { signal: hostSignal }) }),
    onSuccess: status => {
      queryClient.setQueryData(statusKey, status)
      void queryClient.invalidateQueries({ queryKey: ['dshfiles-usage'] })
    },
  })

  const now = statusQuery.dataUpdatedAt === 0 ? mountedAt : statusQuery.dataUpdatedAt
  const range = rangeOf(preferences, now)
  const purposes = preferences.purposes.length === 0 ? undefined : preferences.purposes
  const status = statusQuery.data
  /** Toggles one purpose in the Purpose menu; an empty choice is "All". */
  const togglePurpose = (purpose: RequestPurpose, on: boolean): void => {
    const chosen = new Set(preferences.purposes)
    if (on) chosen.add(purpose)
    else chosen.delete(purpose)
    update({ purposes: UsageFoldModel.REQUEST_PURPOSES.filter((item: RequestPurpose) => chosen.has(item)) })
  }
  const onlyPurpose = purposes?.length === 1 ? purposes[0] : undefined
  const purposeSummary =
    purposes === undefined ? 'All' : onlyPurpose === undefined ? `${String(purposes.length)} selected` : UsageFormattingModel.purposeLabels[onlyPurpose]
  const groupByLabel = GROUP_BY_OPTIONS.find(option => option.value === preferences.groupBy)?.label ?? 'Model'

  const indexState =
    status === undefined
      ? 'Connecting…'
      : status.indexing
        ? 'Indexing thread logs…'
        : `${indexedLogsLabel(status.indexedFiles)}${status.lastIndexedAt === null ? '' : ` · ${UsageFormattingModel.formatAgo(status.lastIndexedAt, now, relativeTime)}`}`
  const indexError = status?.lastError == null ? null : `Indexing failed. Re-index to retry. ${status.lastError}`
  const refreshError = refresh.isError ? errorMessage(refresh.error, 'Re-indexing failed. Retry.') : null

  return (
    <Page
      scroll
      // A data page sits on the wide frame, min(100%, 1200px): charts and tables share the header's edges (round 5 A2).
      width="wide"
      className="dshx:bg-background dshx:text-foreground"
      // Usage's own bar-chart glyph, the left column entry's, in the Observe tone before the h1 (council round 18, D2).
      mark={<UsageGlyph />}
      markTone="observe"
      heading="Usage"
      description={USAGE_PAGE_DESCRIPTION}
      meta={
        <span aria-live="polite" className="dshx:text-xs dshx:text-muted-foreground">
          {indexState}
        </span>
      }
      actions={[reindexAction({ healthy: indexError === null && refreshError === null, pending: refresh.isPending, onSelect: () => refresh.mutate() })]}
    >
      <Tabs
        value={preferences.tab}
        onValueChange={value => update({ tab: USAGE_TABS.find(tab => tab === value) ?? 'charts' })}
        className="dshx:min-w-0 dshx:gap-4"
      >
        <div className="dshx:min-w-0 dshx:overflow-x-auto dshx:border-b dshx:border-border">
          <TabsList variant="line" aria-label="Usage views">
            {USAGE_TAB_ITEMS.map(tab => (
              <TabsTrigger key={tab.value} value={tab.value}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value={preferences.tab} className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-4">
          {[indexError, refreshError].map(message =>
            message === null ? null : (
              <Alert key={message} variant="destructive">
                <AlertDescription className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2">
                  <span className="dshx:min-w-0 dshx:flex-1">{message}</span>
                  <Button variant="outline" size="sm" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
                    Retry
                  </Button>
                </AlertDescription>
              </Alert>
            ),
          )}

          {preferences.tab === 'quota' ? (
            <UsageQuota.Tab panelId={props.panelId} />
          ) : (
            <>
              {/* Two groups, 16 px apart: the range (segments and Custom), then the view triggers, each named in one
                  grammar ("Grain: Daily", "Group: Model", "Purpose: All") (council round 11, D1). */}
              <div
                className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-x-4 dshx:gap-y-2"
                role="group"
                aria-label="Filters"
              >
                {/* On a narrow pane the range fits its line: Custom becomes its calendar glyph (its name stays for screen
                    readers) instead of pushing the segments into a sideways scroller. */}
                <div className="dshx:flex dshx:min-w-0 dshx:max-w-full dshx:flex-wrap dshx:items-center dshx:gap-2" data-usage-filter-group="range">
                  {/* The range filters one page under the section tabs: a quiet ToggleGroup, so the page draws one level of
                      tabs, not underline tabs over a segmented track (round ten 10b). A custom range presses no preset. */}
                  <ToggleGroup
                    type="single"
                    variant="quiet"
                    spacing={1}
                    aria-label="Time range"
                    value={preferences.preset === 'custom' ? '' : preferences.preset}
                    onValueChange={value => {
                      const preset = PRESET_OPTIONS.find(option => option.value === value)?.value
                      if (preset === undefined) return
                      update({
                        preset,
                        bucket: preset === 'today' ? 'hour' : preferences.bucket === 'hour' && preferences.preset === 'today' ? 'day' : preferences.bucket,
                      })
                    }}
                  >
                    {PRESET_OPTIONS.map(option => (
                      <ToggleGroupItem key={option.value} value={option.value}>
                        {option.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  {/* A trigger that shows a value (the range) takes the field look of the selects beside it; the range
                    replacing "Custom" is the pressed cue (council round 7, D3 / A4). It ends with the chevron the triggers
                    beside it end with, so it reads as one of them, not as an outlined action (council round 14, D1). */}
                  <Popover open={customOpen} onOpenChange={setCustomOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        variant="field"
                        aria-pressed={preferences.preset === 'custom'}
                        onClick={() => {
                          if (preferences.preset === 'custom') return
                          update({
                            preset: 'custom',
                            bucket: preferences.bucket === 'hour' && preferences.preset === 'today' ? 'day' : preferences.bucket,
                            ...(preferences.customFrom === '' && { customFrom: dateInputValue(range.from), customTo: dateInputValue(moveDays(range.to, -1)) }),
                          })
                        }}
                      >
                        <CalendarIcon aria-hidden />
                        {preferences.preset === 'custom' ? (
                          `${formatShortDay(range.from)} – ${formatShortDay(range.to - 1)}`
                        ) : (
                          <span className="dshx:@max-pane-narrow:sr-only">Custom</span>
                        )}
                        <ChevronDownIcon aria-hidden />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="dshx-root dshx:flex dshx:w-auto dshx:items-center dshx:gap-2 dshx:p-3 dshx:text-xs">
                      <Input
                        type="date"
                        aria-label="From date"
                        className="dshx:h-8 dshx:w-36"
                        value={preferences.customFrom}
                        onChange={event => update({ preset: 'custom', customFrom: event.target.value })}
                      />
                      <span aria-hidden>→</span>
                      <Input
                        type="date"
                        aria-label="To date"
                        className="dshx:h-8 dshx:w-36"
                        value={preferences.customTo}
                        onChange={event => update({ preset: 'custom', customTo: event.target.value })}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
                {/* Not shrink-0: on a phone the group is as wide as the pane and its selects wrap, never off the edge (10b). */}
                <div className="dshx:flex dshx:min-w-0 dshx:max-w-full dshx:flex-wrap dshx:items-center dshx:gap-2" data-usage-filter-group="view">
                  <Select value={preferences.bucket} onValueChange={value => update({ bucket: BUCKETS.find(bucket => bucket === value) ?? 'day' })}>
                    <SelectTrigger aria-label={`Grain: ${BUCKET_LABELS[preferences.bucket]}`} className="dshx:justify-start dshx:gap-1.5">
                      <span className="dshx:text-muted-foreground">Grain:</span>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="dshx-root">
                      {BUCKETS.map(bucket => (
                        <SelectItem key={bucket} value={bucket}>
                          {BUCKET_LABELS[bucket]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {preferences.tab === 'charts' ? (
                    <Select
                      value={preferences.groupBy}
                      onValueChange={value => update({ groupBy: GROUP_BY_OPTIONS.find(option => option.value === value)?.value ?? 'model' })}
                    >
                      <SelectTrigger aria-label={`Group: ${groupByLabel}`} className="dshx:justify-start dshx:gap-1.5">
                        <span className="dshx:text-muted-foreground">Group:</span>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="dshx-root">
                        {GROUP_BY_OPTIONS.map(option => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                  {/* Seven purposes as chips took a row of their own; a named menu keeps the filters on one line. */}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="field" aria-label={`Purpose: ${purposeSummary}`}>
                        <span className="dshx:text-muted-foreground">Purpose:</span>
                        {purposeSummary}
                        <ChevronDownIcon aria-hidden />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="dshx-root">
                      <DropdownMenuCheckboxItem
                        checked={purposes === undefined}
                        onSelect={event => event.preventDefault()}
                        onCheckedChange={() => update({ purposes: [] })}
                      >
                        All
                      </DropdownMenuCheckboxItem>
                      <DropdownMenuSeparator />
                      {UsageFoldModel.REQUEST_PURPOSES.map(purpose => (
                        <DropdownMenuCheckboxItem
                          key={purpose}
                          checked={purposes?.includes(purpose) ?? false}
                          onSelect={event => event.preventDefault()}
                          onCheckedChange={checked => togglePurpose(purpose, checked)}
                        >
                          {UsageFormattingModel.purposeLabels[purpose]}
                        </DropdownMenuCheckboxItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>

              {preferences.tab === 'log' ? (
                <>
                  {thread === null ? null : (
                    <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2 dshx:text-xs" role="status">
                      <span className="dshx:min-w-0 dshx:truncate">
                        Thread: <span className="dshx:font-medium">{thread.label}</span>
                      </span>
                      <Button size="xs" variant="ghost" onClick={() => state.setThread(null)}>
                        Show every thread
                      </Button>
                    </div>
                  )}
                  <RequestLog
                    range={range}
                    purposes={purposes}
                    search={logSearch}
                    onSearch={setLogSearch}
                    openThread={props.openThread}
                    {...(thread === null ? {} : { sessionId: thread.sessionId })}
                  />
                </>
              ) : preferences.tab === 'charts' ? (
                <UsageCharts
                  range={range}
                  purposes={purposes}
                  bucket={preferences.bucket}
                  groupBy={preferences.groupBy}
                  onGroupBy={groupBy => update({ groupBy })}
                  pricingNote={`List-price estimate from the models.dev price catalog (${
                    status?.pricingFetchedAt == null
                      ? 'no catalog cached yet'
                      : `updated ${UsageFormattingModel.formatAgo(status.pricingFetchedAt, now, relativeTime)}`
                  }). Subscription traffic is priced as if it were metered.`}
                  onShowRequests={(search, groupBy) => {
                    if (groupBy === 'purpose') {
                      const purpose = Schema.decodeUnknownOption(purposeSchema)(search)
                      if (Option.isNone(purpose)) return
                      setLogSearch('')
                      update({ tab: 'log', purposes: [purpose.value] })
                      return
                    }
                    setLogSearch(search)
                    update({ tab: 'log' })
                  }}
                  openThread={props.openThread}
                />
              ) : (
                <UsageToolsTab range={range} bucket={preferences.bucket} />
              )}
            </>
          )}
        </TabsContent>
      </Tabs>
    </Page>
  )
}
