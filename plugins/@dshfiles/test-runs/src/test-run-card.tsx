import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives'
import { FilePath } from '@dshfiles/plugin-ui/components/code-block'
import { locationFrame, StackTrace } from '@dshfiles/plugin-ui/components/stack-trace'
import { StatusIcon, ToolCard } from '@dshfiles/plugin-ui/components/tool-card'
import { HeightReveal } from '@dshfiles/plugin-ui/components/motion/height-reveal'
import { ShimmerText } from '@dshfiles/plugin-ui/components/motion/text'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, CircleCheckIcon, CopyIcon, RotateCwIcon, SparklesIcon } from '@dshfiles/plugin-ui/icons'
import { formatDurationMs } from '@dshfiles/plugin-ui/lib/format-duration'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { animate, motionSafe, springs, staggers } from '@dshfiles/plugin-ui/motion'
import { useSlidingIndicator } from '@dshfiles/plugin-ui/motion/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { VitestReport, type TestCase, type TestFailure, type TestFile, type TestRun } from './vitest-report.js'

type Filter = 'all' | 'failed' | 'skipped' | 'slow'

export interface TestRunActions {
  readonly askToFix: (text: string) => boolean
}

type OpenFile = (path: string, options?: { readonly line?: number }) => void

const isFailing = (test: TestCase): boolean => test.status === 'failed' || test.status === 'timeout'

const formatDuration = (milliseconds: number | undefined): string => (milliseconds === undefined ? '' : formatDurationMs(milliseconds))

const matchesFilter = (test: TestCase, filter: Filter): boolean => {
  if (filter === 'failed') return isFailing(test)
  if (filter === 'skipped') return test.status === 'skipped'
  if (filter === 'slow') return VitestReport.isSlow(test)
  return true
}

/**
 * A passed file keeps the circled check, muted: the card's own status is the one green check of a verified all-pass run
 * (DESIGN.md colour rule 3), so a list of passed files never repeats it.
 */
const FileStatusIcon = (props: { readonly status: TestFile['status'] }) =>
  props.status === 'passed' ? (
    <CircleCheckIcon aria-hidden className="dshx:size-3.5 dshx:text-muted-foreground" />
  ) : (
    <StatusIcon status={props.status} variant="group" />
  )

/** A passed test inside the card is a muted check for the same reason, whatever colour the kit gives a lone passed step. */
const TestStatusIcon = (props: { readonly status: TestCase['status'] }) =>
  props.status === 'passed' ? <CheckIcon aria-hidden className="dshx:size-3.5 dshx:text-muted-foreground" /> : <StatusIcon status={props.status} />

/** ToolCard's `title` is the card's visible label, not hover help: it rides a props object so the native-title rule stays about hover help. */
const cardLabel = (title: string) => ({ title })

const FailureDetail = (props: {
  readonly failure: TestFailure
  readonly file: string
  readonly test: TestCase
  readonly actions: TestRunActions | undefined
  readonly openFile: OpenFile
}) => {
  const failure = props.failure
  const timedOut = props.test.status === 'timeout'
  return (
    <div className="dshx:flex dshx:flex-col dshx:gap-3 dshx:py-2 dshx:pl-6">
      {timedOut ? (
        <div className="dshx:flex dshx:flex-col dshx:gap-1">
          <span className="dshx:text-sm dshx:font-medium">{failure.message.replace(/\.$/, '')}</span>
          {failure.hint !== undefined && <span className="dshx:text-xs dshx:text-muted-foreground">{failure.hint}</span>}
        </div>
      ) : (
        <div className="dshx:flex dshx:flex-col dshx:gap-1 dshx:font-mono dshx:text-xs">
          <span className="dshx:text-muted-foreground">{failure.errorName}</span>
          <span className="dshx:break-words dshx:whitespace-pre-wrap">{failure.message}</span>
          {failure.hint !== undefined && <span className="dshx:whitespace-pre-wrap dshx:text-muted-foreground">{failure.hint}</span>}
        </div>
      )}
      {failure.diff.length > 0 && (
        <div className="dshx:overflow-hidden dshx:rounded-lg dshx:border dshx:border-border dshx:font-mono dshx:text-xs">
          <div className="dshx:flex dshx:gap-3 dshx:border-b dshx:border-border dshx:px-3 dshx:py-1.5 dshx:text-muted-foreground">
            <span>
              <span className="dshx:text-success">-</span> Expected
            </span>
            <span>
              <span className="dshx:text-destructive">+</span> Received
            </span>
          </div>
          <div className="dshx:overflow-x-auto dshx:py-1">
            {failure.diff.map((line, index) => (
              <div
                className={cn(
                  'dshx:flex dshx:gap-3 dshx:px-3 dshx:whitespace-pre',
                  line.kind === 'expected' && 'dshx:bg-success/10',
                  line.kind === 'received' && 'dshx:bg-destructive/10',
                )}
                key={index}
              >
                <span
                  className={cn('dshx:w-2 dshx:shrink-0', line.kind === 'expected' && 'dshx:text-success', line.kind === 'received' && 'dshx:text-destructive')}
                >
                  {line.kind === 'expected' ? '-' : line.kind === 'received' ? '+' : ''}
                </span>
                <span>{line.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <StackTrace codeFrame={failure.codeFrame} frames={failure.frames.map(locationFrame)} location={failure.location} openFile={props.openFile} />
      <div className="dshx:flex dshx:items-center dshx:gap-1">
        {props.actions !== undefined && (
          <>
            <Button onClick={() => props.actions?.askToFix(VitestReport.fixPrompt(props))} size="xs" type="button" variant="outline">
              <SparklesIcon /> Ask to fix
            </Button>
            <Button onClick={() => props.actions?.askToFix(VitestReport.rerunPrompt(props))} size="xs" type="button" variant="ghost">
              <RotateCwIcon /> Rerun
            </Button>
          </>
        )}
        <Button aria-label="Copy failure" onClick={() => void writeClipboard(failure.raw)} size="icon" type="button" variant="ghost" className="dshx:size-6">
          <CopyIcon />
        </Button>
      </div>
    </div>
  )
}

const TestRow = (props: {
  readonly test: TestCase
  readonly file: string
  readonly suitePrefix: string | undefined
  readonly actions: TestRunActions | undefined
  readonly openFile: OpenFile
  readonly openFailures: boolean
}) => {
  const failing = isFailing(props.test)
  const [open, setOpen] = useState(failing && props.openFailures)
  const expandable = props.test.failure !== undefined
  return (
    <li className="dshx:flex dshx:flex-col">
      <button
        aria-expanded={expandable ? open : undefined}
        className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2 dshx:py-1 dshx:text-left dshx:text-sm"
        disabled={!expandable}
        onClick={() => setOpen(value => !value)}
        type="button"
      >
        <TestStatusIcon status={props.test.status} />
        <span className={cn('dshx:min-w-0 dshx:flex-1 dshx:truncate', !failing && 'dshx:text-muted-foreground')}>
          {props.suitePrefix !== undefined && props.suitePrefix !== '' && <span className="dshx:text-muted-foreground">{props.suitePrefix} › </span>}
          {props.test.title}
        </span>
        {props.test.status === 'timeout' && <span className="dshx:text-xs dshx:text-destructive">timed out</span>}
        <span className="dshx:text-xs dshx:text-muted-foreground">{formatDuration(props.test.durationMs)}</span>
        {expandable && (open ? <ChevronUpIcon className="dshx:size-3.5" /> : <ChevronDownIcon className="dshx:size-3.5" />)}
      </button>
      {props.test.failure !== undefined && (
        <HeightReveal open={open}>
          <FailureDetail actions={props.actions} failure={props.test.failure} file={props.file} openFile={props.openFile} test={props.test} />
        </HeightReveal>
      )}
    </li>
  )
}

const FileRow = (props: {
  readonly file: TestFile
  readonly filter: Filter
  readonly actions: TestRunActions | undefined
  readonly openFile: OpenFile
  readonly openFailures: boolean
}) => {
  const [open, setOpen] = useState(props.file.status === 'failed' && props.openFailures)
  const tests = props.file.tests.filter(test => matchesFilter(test, props.filter))
  const suitesNamed = tests.every(test => test.suitesKnown)
  const groups = new Map<string, TestCase[]>()
  for (const test of tests) {
    const suite = suitesNamed ? test.suites.join(' > ') : ''
    const suiteTests = groups.get(suite)
    if (suiteTests === undefined) groups.set(suite, [test])
    else suiteTests.push(test)
  }
  const meta = [
    props.file.failedCount > 0 ? `${props.file.failedCount} failed` : undefined,
    props.file.testCount === undefined ? undefined : `${props.file.testCount} ${props.file.testCount === 1 ? 'test' : 'tests'}`,
    props.file.skippedCount > 0 ? `${props.file.skippedCount} skipped` : undefined,
  ].filter(part => part !== undefined)
  return (
    <li className="dshx:flex dshx:flex-col">
      <button
        aria-expanded={open}
        className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2 dshx:py-1.5 dshx:text-left"
        onClick={() => setOpen(value => !value)}
        type="button"
      >
        <FileStatusIcon status={props.file.status} />
        <FilePath path={props.file.path} />
        <span className="dshx:ml-auto dshx:shrink-0 dshx:text-xs dshx:text-foreground dshx:@max-pane-narrow:hidden">{meta.join(' · ')}</span>
        <span className="dshx:shrink-0 dshx:text-xs dshx:text-muted-foreground">{formatDuration(props.file.durationMs)}</span>
        {open ? <ChevronUpIcon className="dshx:size-3.5 dshx:shrink-0" /> : <ChevronDownIcon className="dshx:size-3.5 dshx:shrink-0" />}
      </button>
      <HeightReveal open={open}>
        <div className="dshx:ml-2 dshx:flex dshx:flex-col dshx:gap-1 dshx:border-l dshx:border-border dshx:pl-4">
          {props.file.error !== undefined && (
            <FailureDetail
              actions={props.actions}
              failure={props.file.error}
              file={props.file.path}
              openFile={props.openFile}
              test={{ suites: [], suitesKnown: true, title: props.file.path, status: 'failed', durationMs: undefined, failure: props.file.error }}
            />
          )}
          {[...groups].map(([suite, suiteTests]) => (
            <div className="dshx:flex dshx:flex-col" key={suite}>
              {suite !== '' && <span className="dshx:py-1 dshx:text-sm dshx:font-medium">{suite}</span>}
              <ul className={cn('dshx:flex dshx:flex-col', suite !== '' && 'dshx:border-l dshx:border-border dshx:pl-4')}>
                {suiteTests.map(test => (
                  <TestRow
                    actions={props.actions}
                    file={props.file.path}
                    key={`${test.suites.join('>')}>${test.title}`}
                    openFailures={props.openFailures}
                    openFile={props.openFile}
                    suitePrefix={suitesNamed ? undefined : test.suites.join(' › ')}
                    test={test}
                  />
                ))}
              </ul>
            </div>
          ))}
          {props.file.tests.length === 0 && props.file.error === undefined && (
            <span className="dshx:py-1 dshx:text-xs dshx:text-muted-foreground">
              The reporter listed no test of this file; run with --reporter=verbose to see them.
            </span>
          )}
        </div>
      </HeightReveal>
    </li>
  )
}

/** Passed, failed and skipped shares of the run; the segments grow in one after another when the card opens. */
const TallyBar = (props: { readonly tally: TestRun['testTally'] }) => {
  const ref = useRef<HTMLDivElement>(null)
  const { passed, failed, skipped, total } = props.tally
  const percent = (value: number): string => `${total === 0 ? 0 : (value / total) * 100}%`
  useLayoutEffect(() => {
    const segments = Array.from(ref.current?.children ?? [])
    if (segments.length === 0) return
    const controls = animate(
      segments,
      { transform: ['scaleX(0)', 'scaleX(1)'] },
      motionSafe({ ...springs.smooth, delay: (index: number) => index * staggers.loose }),
    )
    return () => controls.complete()
  }, [passed, failed, skipped])
  return (
    <div aria-hidden className="dshx:flex dshx:h-1 dshx:overflow-hidden dshx:rounded-full dshx:bg-muted" ref={ref}>
      <span className="dshx:origin-left dshx:bg-success" style={{ width: percent(passed) }} />
      <span className="dshx:origin-left dshx:bg-destructive" style={{ width: percent(failed) }} />
      <span className="dshx:origin-left dshx:bg-muted-foreground/30" style={{ width: percent(skipped) }} />
    </div>
  )
}

const FILTERS = ['all', 'failed', 'skipped', 'slow'] as const satisfies readonly Filter[]

/**
 * A filter over one list, so a toggle group (one Tab stop, arrow keys) whose highlight slides to the selected filter.
 * A filter that would match nothing ("Skipped 0", "Slow 0") is not offered.
 */
const FilterTabs = (props: { readonly value: Filter; readonly counts: Readonly<Record<Filter, number>>; readonly onChange: (filter: Filter) => void }) => {
  const { ref, indicatorRef } = useSlidingIndicator<HTMLDivElement, HTMLSpanElement>(props.value)
  return (
    <div className="dshx:relative" ref={ref}>
      <span aria-hidden className="dshx:pointer-events-none dshx:absolute dshx:rounded-md dshx:bg-muted dshx:opacity-0" ref={indicatorRef} />
      <ToggleGroup
        aria-label="Test filters"
        className="dshx:flex-wrap"
        onValueChange={next => {
          const filter = FILTERS.find(candidate => candidate === next)
          if (filter !== undefined) props.onChange(filter)
        }}
        spacing={1}
        type="single"
        value={props.value}
      >
        {VitestReport.shownFilters(FILTERS, props.counts, props.value).map(candidate => (
          <ToggleGroupItem
            className={cn(
              'dshx:relative dshx:h-auto dshx:min-w-0 dshx:px-2 dshx:py-0.5 dshx:font-normal dshx:capitalize dshx:transition-colors dshx:hover:bg-transparent dshx:data-[state=on]:bg-transparent dshx:data-[state=on]:text-foreground dshx:motion-reduce:transition-none',
              props.value === candidate ? 'dshx:font-medium dshx:text-foreground' : 'dshx:text-muted-foreground dshx:hover:text-foreground',
            )}
            data-indicator-key={candidate}
            key={candidate}
            value={candidate}
          >
            {candidate} <span className="dshx:tabular-nums">{props.counts[candidate]}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}

/** Settled Vitest run: progress bar, filters, per-file results and failure detail. */
export const TestRunCard = (props: {
  readonly run: TestRun
  readonly actions: TestRunActions | undefined
  readonly openFile: OpenFile
  readonly openFailures: boolean
}) => {
  const tally = props.run.testTally
  const failing = tally.failed > 0 || props.run.fileTally.failed > 0
  const [open, setOpen] = useState(failing && props.openFailures)
  const [filter, setFilter] = useState<Filter>('all')
  const allTests = props.run.files.flatMap(file => file.tests)
  const counts = {
    all: tally.total,
    failed: tally.failed,
    skipped: tally.skipped,
    slow: allTests.filter(test => VitestReport.isSlow(test)).length,
  } satisfies Record<Filter, number>
  const files = props.run.files.filter(
    file => filter === 'all' || (filter === 'failed' && file.error !== undefined) || file.tests.some(test => matchesFilter(test, filter)),
  )
  const headline = VitestReport.summaryParts(props.run)
  return (
    <ToolCard
      {...cardLabel('Ran tests')}
      className="dshx:@container"
      meta={formatDuration(props.run.durationMs)}
      onToggle={() => setOpen(value => !value)}
      open={open}
      status={failing ? 'failed' : 'passed'}
      // The card prints the run's own duration, so the tool-call timing label stays off it (tool-meta reads this mark).
      // Only the failed count takes the failure colour: "4 passed" in red reads as four more failures. The other counts are
      // ink; the status icon before them is the run's one green check when everything passed.
      summary={
        <span data-tool-card-timing="own">
          {headline.map((part, index) => (
            <span className={part.failed ? 'dshx:text-destructive' : 'dshx:text-foreground'} key={part.text}>
              {index > 0 && ' · '}
              {part.text}
            </span>
          ))}
        </span>
      }
    >
      <div className="dshx:flex dshx:flex-col dshx:gap-2 dshx:py-1" data-test-runs-card="">
        <TallyBar tally={tally} />
        <FilterTabs counts={counts} onChange={setFilter} value={filter} />
        <ul className="dshx:flex dshx:flex-col">
          {files.map(file => (
            <FileRow actions={props.actions} file={file} filter={filter} key={file.path} openFailures={props.openFailures} openFile={props.openFile} />
          ))}
        </ul>
        {props.run.unlistedFiles > 0 && filter === 'all' && (
          <span className="dshx:flex dshx:items-center dshx:gap-2 dshx:text-xs dshx:text-muted-foreground">
            <CircleCheckIcon aria-hidden className="dshx:size-4" />
            {props.run.unlistedFiles} more {props.run.unlistedFiles === 1 ? 'file' : 'files'} passed
          </span>
        )}
      </div>
    </ToolCard>
  )
}

/** While the shell call runs the Host streams no output, so the count of finished tests is unknown. */
export const TestRunPending = (props: { readonly command: string }) => (
  <span data-test-runs-card="running">
    <ToolCard
      {...cardLabel('Running tests')}
      expandable={false}
      onToggle={() => undefined}
      open={false}
      status="running"
      summary={<ShimmerText className="dshx:font-mono dshx:text-xs">{props.command}</ShimmerText>}
    />
  </span>
)
