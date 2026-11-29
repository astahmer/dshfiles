import { Chart, ChartFrame, barY, colorLegend, defineChart, lineY, scaleBand, scaleLinear, scalePoint, text, tooltip } from '@dshfiles/plugin-ui/chart'
import { EmptyState } from '@dshfiles/plugin-ui/components/page'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { SlidingSegments, type SlidingSegmentOption } from '@dshfiles/plugin-ui/components/motion/sliding-segments'
import { runHostRequest } from '@dshfiles/plugin-ui/lib/host-request'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { BAND_PADDING, BAR_GEOMETRY, CHART_GRID, VALUE_SCALE, singleBucketTotal, TrendChart, trendRows as buildTrendRows } from './chart-geometry.js'
import { DATA_SERIES, FAILED_SERIES } from './data-series.js'
import { errorMessage, keepPreviousData, useQuery } from '@dshfiles/plugin-ui/query'
import { useApi } from '@dshfiles/dshx/client'
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { usageApi, type ChartQuery } from './api.js'
import { trendCaption } from './trend-caption.js'
import { UsageBucketsModel } from './buckets.js'
import { JevUsageCard } from './jev-usage-card.js'
import { CostSummary, usageIsEmpty } from './cost-summary.js'
import type { RequestPurpose } from './fold.js'
import { UsageFormattingModel, type OpenThread } from './format.js'
import { UsageBreakdownTable, UsageCalendar } from './usage-history.js'
import { UsageSpendMap } from './usage-spend-map.js'
import { TrendKey } from './trend-key.js'

const DAY_MS = UsageBucketsModel.DAY_MS
const CHART_HEIGHT = 220

const TOKEN_KINDS = ['Input', 'Cache read', 'Cache write', 'Output'] as const

const TREND_METRICS: readonly SlidingSegmentOption<'cost' | 'tokens' | 'requests'>[] = [
  { value: 'cost', label: 'Cost' },
  { value: 'tokens', label: 'Tokens' },
  { value: 'requests', label: 'Requests' },
]

/** Purpose ids arrive as series keys; the legend and tooltips show their product names. */
const purposeLabelsByKey = new Map(Object.entries(UsageFormattingModel.purposeLabels))

/**
 * The trend chart's card: the hairline card the numbers above and "Where it went" below take (8 px radius, 16 px sides,
 * the title 14 px from the top edge), so the three read as one rhythm. Its foot is 6 px: the chart already leaves room
 * under its legend (council round 6, D1).
 */
export const TREND_CARD = 'dshx:rounded-lg dshx:border dshx:border-border dshx:bg-card dshx:px-4 dshx:pt-3.5 dshx:pb-1.5 dshx:@max-pane-narrow:px-3'

/** The value axis and the card's sides take about this much of the measured width before the plot starts. */
const Y_AXIS_ALLOWANCE_PX = 72

const Panel = (props: { readonly title?: string; readonly description?: string; readonly className?: string; readonly children: ReactNode }): JSX.Element => (
  <ChartFrame title={props.title} description={props.description} className={cn('dshx:border-t dshx:border-border dshx:pt-4', props.className)}>
    {props.children}
  </ChartFrame>
)

export const UsageCharts = (props: {
  readonly range: { readonly from: number; readonly to: number }
  readonly purposes: readonly RequestPurpose[] | undefined
  readonly bucket: 'hour' | 'day'
  readonly groupBy: ChartQuery['groupBy']
  readonly onGroupBy: (groupBy: ChartQuery['groupBy']) => void
  readonly onShowRequests: (search: string, groupBy: ChartQuery['groupBy']) => void
  readonly openThread: OpenThread
  /** The estimate's caveat, shown as a tooltip on the cost number. */
  readonly pricingNote: string
}): JSX.Element => {
  const api = useApi(usageApi)
  const [now] = useState(() => Date.now())
  const [trendMetric, setTrendMetric] = useState<'cost' | 'tokens' | 'requests'>('cost')
  const tzOffsetMinutes = -new Date(props.range.from).getTimezoneOffset()
  const query: ChartQuery = {
    from: props.range.from,
    to: props.range.to,
    ...(props.purposes !== undefined && { purposes: [...props.purposes] }),
    bucket: props.bucket,
    groupBy: props.groupBy,
    tzOffsetMinutes,
  }
  const charts = useQuery({
    queryKey: ['dshfiles-usage', 'charts', query],
    queryFn: ({ signal }) => runHostRequest({ signal, request: hostSignal => api.charts(query, { signal: hostSignal }) }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
  const monthOfNow = new Date(now)
  const jevRange = {
    from: new Date(monthOfNow.getFullYear(), monthOfNow.getMonth(), 1).getTime(),
    to: new Date(monthOfNow.getFullYear(), monthOfNow.getMonth() + 1, 1).getTime(),
  }
  const jevUsage = useQuery({
    queryKey: ['dshfiles-usage', 'jev', jevRange.from],
    queryFn: ({ signal }) => runHostRequest({ signal, request: hostSignal => api.jevUsage(jevRange, { signal: hostSignal }) }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
  })
  const view = charts.data

  const series = useMemo(() => {
    const keyOf = (key: string): string => (props.groupBy === 'purpose' ? (purposeLabelsByKey.get(key) ?? key) : key)
    const starts = [
      ...new Set([
        ...UsageBucketsModel.bucketStarts({ from: props.range.from, to: props.range.to, bucket: props.bucket, offsetMs: tzOffsetMinutes * 60_000 }),
        ...(view?.buckets ?? []).map(row => row.start),
        ...(view?.latency ?? []).map(row => row.start),
      ]),
    ].sort((left, right) => left - right)
    const labels = starts.map(start => UsageBucketsModel.bucketKey(start))
    const labelOf = new Map(starts.map((start, index) => [start, labels[index] ?? '']))
    const buckets = view?.buckets ?? []
    // Band scales take their domain from the rows, so every bucket gets a zero row and empty days keep their slot.
    const firstKey = view?.keys[0] ?? ''
    const missing = (rows: readonly { readonly label: string }[]): string[] => {
      const present = new Set(rows.map(row => row.label))
      return labels.filter(label => !present.has(label))
    }
    const trend = (metric: 'cost' | 'tokens' | 'requests') =>
      buildTrendRows({ labels, buckets, labelOf: start => labelOf.get(start) ?? '', keyOf, firstKey, metric })
    const totals = new Map<number, { input: number; cacheRead: number; cacheWrite: number; output: number; requests: number; failed: number }>()
    for (const row of buckets) {
      const total = totals.get(row.start) ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: 0, failed: 0 }
      total.input += row.input
      total.cacheRead += row.cacheRead
      total.cacheWrite += row.cacheWrite
      total.output += row.output
      total.requests += row.requests
      total.failed += row.failed
      totals.set(row.start, total)
    }
    const tokens = [...totals.entries()].flatMap(([start, total]) => {
      const label = labelOf.get(start) ?? ''
      return [
        { label, kind: 'Input', tokens: total.input },
        { label, kind: 'Cache read', tokens: total.cacheRead },
        { label, kind: 'Cache write', tokens: total.cacheWrite },
        { label, kind: 'Output', tokens: total.output },
      ].filter(row => row.tokens > 0)
    })
    tokens.push(...missing(tokens).map(label => ({ label, kind: 'Input', tokens: 0 })))
    const cache = [...totals.entries()].flatMap(([start, total]) => {
      const ratio = UsageFormattingModel.cacheHitRatio(total)
      return ratio === null ? [] : [{ label: labelOf.get(start) ?? '', percent: Math.round(ratio * 1000) / 10 }]
    })
    const requests = [...totals.entries()].flatMap(([start, total]) => [
      { label: labelOf.get(start) ?? '', outcome: 'Succeeded or aborted', count: total.requests - total.failed },
      { label: labelOf.get(start) ?? '', outcome: 'Failed', count: total.failed },
    ])
    requests.push(...missing(requests).map(label => ({ label, outcome: 'Succeeded or aborted', count: 0 })))
    const latency = (view?.latency ?? []).flatMap(row => {
      const label = labelOf.get(row.start) ?? ''
      return [
        { label, metric: 'TTFT p50', ms: row.ttftP50 },
        { label, metric: 'TTFT p90', ms: row.ttftP90 },
        { label, metric: 'Duration p50', ms: row.durationP50 },
        { label, metric: 'Duration p90', ms: row.durationP90 },
      ].flatMap(entry => (entry.ms === null ? [] : [{ label: entry.label, metric: entry.metric, ms: entry.ms }]))
    })
    const order = new Map(labels.map((label, index) => [label, index]))
    const byTime = (left: { readonly label: string }, right: { readonly label: string }): number => (order.get(left.label) ?? 0) - (order.get(right.label) ?? 0)
    return {
      labels,
      cost: trend('cost'),
      groupedTokens: trend('tokens'),
      groupedRequests: trend('requests'),
      tokens: tokens.sort(byTime),
      cache,
      requests: requests.sort(byTime),
      latency,
    }
  }, [view, props.range.from, props.range.to, props.bucket, props.groupBy, tzOffsetMinutes])

  // The x axis labels as many buckets as the card's width holds (a phone's 7-day chart labels every other day).
  const [plotWidth, setPlotWidth] = useState<number | null>(null)
  const resizeObserver = useRef<ResizeObserver | null>(null)
  const measureRef = useCallback((element: HTMLDivElement | null) => {
    resizeObserver.current?.disconnect()
    resizeObserver.current = null
    if (element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setPlotWidth(entries[0]?.contentRect.width ?? null))
    observer.observe(element)
    resizeObserver.current = observer
  }, [])
  const tickBudget = UsageBucketsModel.tickBudget(plotWidth === null ? null : plotWidth - Y_AXIS_ALLOWANCE_PX)
  const xAxis = useMemo(
    () => ({
      scale: () => scaleBand<string>().domain(series.labels).padding(BAND_PADDING),
      axis: {
        ticks: {
          format: (value: string) =>
            UsageBucketsModel.sparseTickFormat(series.labels, tickBudget)(value) === ''
              ? ''
              : UsageBucketsModel.bucketKeyLabel(value, props.bucket, props.range.to - props.range.from > DAY_MS),
        },
      },
    }),
    [series.labels, props.bucket, props.range.from, props.range.to, tickBudget],
  )
  const pointAxis = useMemo(
    () => ({
      scale: () => scalePoint<string>().domain(series.labels).padding(0.5),
      axis: {
        ticks: {
          format: (value: string) =>
            UsageBucketsModel.sparseTickFormat(series.labels, tickBudget)(value) === ''
              ? ''
              : UsageBucketsModel.bucketKeyLabel(value, props.bucket, props.range.to - props.range.from > DAY_MS),
        },
      },
    }),
    [series.labels, props.bucket, props.range.from, props.range.to, tickBudget],
  )

  const trendRows = trendMetric === 'cost' ? series.cost : trendMetric === 'tokens' ? series.groupedTokens : series.groupedRequests
  const trendKeys = useMemo(
    () => (view?.keys ?? []).map(key => (props.groupBy === 'purpose' ? (purposeLabelsByKey.get(key) ?? key) : key)),
    [view?.keys, props.groupBy],
  )
  // One series: its name moves into the header and the chart draws no legend (council round 10, D1).
  const singleSeries = trendKeys.length === 1
  const trendChart = useMemo(() => {
    const formatTrend = (value: number): string => (trendMetric === 'cost' ? UsageFormattingModel.formatCost(value) : UsageFormattingModel.formatCount(value))
    const trendTotal = singleBucketTotal(trendRows, row => row.value)
    const trendLabel = trendTotal === null ? [] : [{ label: trendTotal.label, value: trendTotal.total, text: formatTrend(trendTotal.total) }]
    return defineChart({
      marks: [
        barY(trendRows, { x: 'label', y: 'value', color: 'key', ...BAR_GEOMETRY }),
        text(trendLabel, {
          x: 'label',
          y: 'value',
          text: 'text',
          dy: -8,
          anchor: 'middle',
          fontSize: 11,
          fontWeight: 600,
          fill: 'var(--dsw-alias-label-primary)',
        }),
      ],
      scales: {
        x: xAxis,
        y: {
          ...VALUE_SCALE,
          axis: {
            ticks: {
              count: 4,
              format: value => formatTrend(Number(value)),
            },
          },
        },
      },
      // One series draws no legend: its name sits in the header (council round 10, D1).
      color: singleSeries
        ? { domain: trendKeys, range: [...DATA_SERIES] }
        : { domain: trendKeys, range: [...DATA_SERIES], legend: colorLegend({ placement: 'bottom' }) },
      tooltip: {
        use: tooltip,
        format: point =>
          `${UsageBucketsModel.bucketKeyLabel(point.datum.label, props.bucket, props.range.to - props.range.from > DAY_MS)} · ${'key' in point.datum ? `${point.datum.key}: ` : ''}${formatTrend(point.datum.value)}`,
      },
    })
  }, [trendRows, trendMetric, xAxis, trendKeys, singleSeries, props.bucket, props.range.from, props.range.to])
  const tokenChart = useMemo(
    () =>
      defineChart({
        marks: [barY(series.tokens, { x: 'label', y: 'tokens', color: 'kind', ...BAR_GEOMETRY })],
        scales: {
          x: xAxis,
          y: { ...VALUE_SCALE, axis: { ticks: { count: 4, format: value => UsageFormattingModel.formatCount(Number(value)) } } },
        },
        color: { domain: [...TOKEN_KINDS], range: [...DATA_SERIES], legend: colorLegend({ placement: 'bottom' }) },
        tooltip: {
          use: tooltip,
          format: point =>
            `${UsageBucketsModel.bucketKeyLabel(point.datum.label, props.bucket, props.range.to - props.range.from > DAY_MS)} · ${point.datum.kind}: ${UsageFormattingModel.formatCount(point.datum.tokens)}`,
        },
      }),
    [series.tokens, xAxis, props.bucket, props.range.from, props.range.to],
  )
  const cacheChart = useMemo(
    () =>
      defineChart({
        marks: [lineY(series.cache, { x: 'label', y: 'percent', points: true, strokeWidth: 1.5 })],
        scales: {
          x: pointAxis,
          y: { scale: scaleLinear().domain([0, 100]), grid: CHART_GRID, axis: { ticks: { count: 5, format: value => `${String(value)}%` } } },
        },
        tooltip: {
          use: tooltip,
          format: point =>
            `${UsageBucketsModel.bucketKeyLabel(point.datum.label, props.bucket, props.range.to - props.range.from > DAY_MS)}: ${String(point.datum.percent)}% of prompt tokens from cache`,
        },
      }),
    [series.cache, pointAxis, props.bucket, props.range.from, props.range.to],
  )
  const requestChart = useMemo(
    () =>
      defineChart({
        marks: [barY(series.requests, { x: 'label', y: 'count', color: 'outcome', ...BAR_GEOMETRY })],
        scales: { x: xAxis, y: { ...VALUE_SCALE, axis: { ticks: { count: 4 } } } },
        color: { domain: ['Succeeded or aborted', 'Failed'], range: [DATA_SERIES[0], FAILED_SERIES], legend: colorLegend({ placement: 'bottom' }) },
        tooltip: {
          use: tooltip,
          format: point =>
            `${UsageBucketsModel.bucketKeyLabel(point.datum.label, props.bucket, props.range.to - props.range.from > DAY_MS)} · ${point.datum.outcome}: ${String(point.datum.count)}`,
        },
      }),
    [series.requests, xAxis, props.bucket, props.range.from, props.range.to],
  )
  const latencyChart = useMemo(
    () =>
      defineChart({
        marks: [lineY(series.latency, { x: 'label', y: 'ms', z: 'metric', color: 'metric', points: true, strokeWidth: 1.5 })],
        scales: {
          x: pointAxis,
          y: { ...VALUE_SCALE, axis: { ticks: { count: 4, format: value => UsageFormattingModel.formatDuration(Number(value)) } } },
        },
        color: { domain: ['TTFT p50', 'TTFT p90', 'Duration p50', 'Duration p90'], range: [...DATA_SERIES], legend: colorLegend({ placement: 'bottom' }) },
        tooltip: {
          use: tooltip,
          format: point =>
            `${UsageBucketsModel.bucketKeyLabel(point.datum.label, props.bucket, props.range.to - props.range.from > DAY_MS)} · ${point.datum.metric}: ${UsageFormattingModel.formatDuration(point.datum.ms)}`,
        },
      }),
    [series.latency, pointAxis, props.bucket, props.range.from, props.range.to],
  )

  if (charts.isError)
    return (
      <p role="alert" className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2 dshx:text-xs dshx:text-destructive">
        {errorMessage(charts.error, 'Charts could not be loaded.')}
        <Button variant="outline" size="xs" disabled={charts.isFetching} onClick={() => void charts.refetch()}>
          Retry
        </Button>
      </p>
    )
  if (view === undefined) return <p className="dshx:text-xs dshx:text-muted-foreground">Loading…</p>

  const summary = view.summary
  const days = Math.max(1, (Math.min(now, props.range.to) - props.range.from) / DAY_MS)
  // The Jev block is month to date, whatever range is selected, and draws nothing until a Jev call is recorded.
  const jevCard = (
    // Empty until a Jev call is recorded: hidden then, so it takes no slot in the page's 12 px stack (council round 6, D1).
    <div className="dshx:empty:hidden" data-usage-jev-card>
      <JevUsageCard usage={jevUsage.data} error={jevUsage.error} failed={jevUsage.isError} />
    </div>
  )
  if (usageIsEmpty(summary))
    return (
      <div className="dshx:flex dshx:flex-col dshx:gap-3">
        <EmptyState className="dshx:rounded-lg dshx:border dshx:border-border">
          {props.purposes === undefined ? 'No usage in this range.' : 'No usage for these purposes in this range.'}
        </EmptyState>
        {jevCard}
      </div>
    )

  return (
    <div ref={measureRef} className="dshx:flex dshx:flex-col dshx:gap-3">
      <CostSummary days={days} pricingNote={props.pricingNote} summary={summary} />

      {jevCard}

      <ChartFrame className={TREND_CARD}>
        {/*
         * The page's one metric switch, beside the card's title, so the title and what it measures read as one phrase
         * (council round 5, D1): "Where it went" and the daily calendar follow it. The grouping is on the filter row.
         */}
        <header className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-0.5" data-usage-chart-header>
          <span className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-x-3 dshx:gap-y-1" data-usage-chart-title-row>
            {/* One title for every measure; the switch beside it says which (council round 7, D3). */}
            <span className="dshx:text-sm dshx:font-semibold dshx:text-foreground">Usage over time</span>
            <SlidingSegments size="sm" aria-label="Usage measure" options={TREND_METRICS} value={trendMetric} onValueChange={setTrendMetric} />
          </span>
          <span className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-x-2 dshx:text-xs">
            {trendCaption({ bucket: props.bucket, groupBy: props.groupBy, metric: trendMetric })}
            {singleSeries && trendKeys[0] !== undefined ? <TrendKey label={trendKeys[0]} color={DATA_SERIES[0]} /> : null}
          </span>
        </header>
        <Chart
          ariaLabel={`${trendMetric} over time`}
          ariaDescription={`${trendMetric} per ${props.bucket}, grouped by ${props.groupBy}.`}
          definition={trendChart}
          height={TrendChart.height(trendRows)}
        />
      </ChartFrame>

      {/* "$0.00 / 0%" says nothing: the map waits for a range that cost something. */}
      {view.summary.cost > 0 ? (
        <UsageSpendMap
          view={view}
          metric={trendMetric}
          range={props.range}
          groupBy={props.groupBy}
          onGroupBy={props.onGroupBy}
          onShowRequests={props.onShowRequests}
        />
      ) : null}
      <UsageBreakdownTable view={view} groupBy={props.groupBy} onShowRequests={props.onShowRequests} />
      <UsageCalendar view={view} metric={trendMetric} range={props.range} />

      <div className="dshx:grid dshx:gap-3 dshx:@min-[64rem]:grid-cols-2">
        <Panel title="Tokens" description="Uncached input, cache reads, cache writes and output.">
          <Chart ariaLabel="Tokens over time" ariaDescription="Token counts per bucket split by kind." definition={tokenChart} height={CHART_HEIGHT} />
        </Panel>
        <Panel title="Cache hit ratio" description="Share of prompt tokens read from cache.">
          <Chart
            ariaLabel="Cache hit ratio over time"
            ariaDescription="Percent of prompt tokens served from cache per bucket."
            definition={cacheChart}
            height={CHART_HEIGHT}
          />
        </Panel>
        <Panel title="Requests and failures">
          <Chart
            ariaLabel="Requests over time"
            ariaDescription="Request count per bucket, failed requests stacked on top."
            definition={requestChart}
            height={CHART_HEIGHT}
          />
        </Panel>
        <Panel title="Latency percentiles" description="Successful requests; TTFT is the first stream chunk after the step started.">
          <Chart
            ariaLabel="TTFT and duration percentiles"
            ariaDescription="p50 and p90 time to first token and duration per bucket."
            definition={latencyChart}
            height={CHART_HEIGHT}
          />
        </Panel>
      </div>

      <Panel title="Top threads by cost">
        {view.topThreads.length === 0 ? (
          <EmptyState>No requests in this range.</EmptyState>
        ) : (
          <ol className="dshx:flex dshx:flex-col dshx:gap-0.5">
            {view.topThreads.map(thread => (
              <li key={thread.sessionId}>
                <button
                  type="button"
                  className="dshx:flex dshx:w-full dshx:justify-between dshx:gap-2 dshx:rounded dshx:px-1 dshx:py-1 dshx:text-left dshx:text-xs dshx:text-foreground dshx:hover:bg-accent"
                  onClick={() => props.openThread({ sessionId: thread.sessionId, parentSessionId: null })}
                >
                  <span className="dshx:min-w-0 dshx:truncate">
                    {thread.title ?? 'Untitled thread'}
                    {thread.project === null ? null : <span className="dshx:text-muted-foreground"> · {thread.project}</span>}
                  </span>
                  <span className="dshx:shrink-0 dshx:tabular-nums">
                    {UsageFormattingModel.formatCost(thread.cost)} · {thread.requests.toLocaleString()} req
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </div>
  )
}
