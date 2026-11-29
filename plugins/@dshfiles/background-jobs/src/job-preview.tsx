import type { JobId } from '@deepseek-ai/dsh-jobs/brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { useApi } from '@dshfiles/dshx/client'
import { Alert, AlertDescription } from '@dshfiles/plugin-ui/components/ui/alert'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { ComposerRow } from '@dshfiles/plugin-ui/components/composer-row'
import { ArrowUpRightIcon, ChevronRightIcon, SquareTerminalIcon } from '@dshfiles/plugin-ui/icons'
import { LiveElapsed } from '@dshfiles/plugin-ui/components/live-elapsed'
import { StatusGlyph, type StatusGlyphState } from '@dshfiles/plugin-ui/components/work-status'
import { formatElapsed } from '@dshfiles/plugin-ui/lib/format-duration'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { errorMessage, useMutation } from '@dshfiles/plugin-ui/query'
import type { ToolCallSectionProps } from '@dshfiles/tool-meta/tool-call-sections'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { backgroundJobsApi } from './api.js'
import { JobPreviewModel, type JobPreviewView, type JobsClient } from './job-preview-model.js'
import { JobTitles } from './job-titles.js'
import type { BackgroundJobsKey, BackgroundJobsTranslate } from './locales.js'
import { STATUS_KEY } from './panel.js'

/** What the card reads from its plugin, bound once in the client entry. */
export interface JobPreviewBindings {
  readonly jobs: JobsClient
  readonly t: BackgroundJobsTranslate
  readonly useThreadLabel: () => (sessionId: string) => string
  readonly openThread: (sessionId: string) => void
  readonly openProcesses: () => void
}

/** The service's state is a class instance, so `subscribe` must stay a method call. */
const useJobsSubscribe = (jobs: JobsClient) => useCallback((listener: () => void) => jobs.state.subscribe(listener), [jobs])

const textOfResult = (owner: ToolCallSectionProps['owner']): string | undefined => {
  if (owner.phase !== 'result' || owner.block.isError) return undefined
  return owner.block.content.flatMap(content => (content.type === 'text' ? [content.text] : [])).join('\n')
}

/**
 * One job of the thread's roster, re-rendering only when a field the card shows changes: every roster frame rebuilds
 * its rows and every output frame publishes a new snapshot, and neither may reach anything but this card.
 */
const useJobView = (input: { readonly jobs: JobsClient; readonly sessionId: string; readonly jobId: string }): JobPreviewView | undefined => {
  const { jobs, sessionId, jobId } = input
  // SAFETY: ids come from the Host: the thread on the stage and the job its tool call started.
  useEffect(() => jobs.watchRows(sessionId as SessionId), [jobs, sessionId])
  const last = useRef<JobPreviewView | undefined>(undefined)
  const read = useCallback(() => {
    const row = jobs.state.getSnapshot().rows[sessionId]?.find(candidate => candidate.id === jobId)
    const next = row === undefined ? undefined : JobPreviewModel.viewOf(row)
    if (!JobPreviewModel.sameView(last.current, next)) last.current = next
    return last.current
  }, [jobs, sessionId, jobId])
  return useSyncExternalStore(useJobsSubscribe(jobs), read)
}

/** The job's one clock: ticking on the page's shared second while it runs, its total once it ends. */
const Elapsed = (props: { readonly startedAt: number; readonly finishedAt: number | undefined; readonly live: boolean }): JSX.Element =>
  props.live || props.finishedAt === undefined ? (
    <LiveElapsed since={props.startedAt} active={props.live} className="dshx:shrink-0 dshx:tabular-nums" />
  ) : (
    <span className="dshx:shrink-0 dshx:tabular-nums">{formatElapsed(props.finishedAt - props.startedAt)}</span>
  )

/** The registry's lifecycle on the six-status glyph: a stopped job is Stopped, not Failed. */
const GLYPH = {
  running: 'working',
  stopping: 'working',
  completed: 'done',
  failed: 'failed',
  killed: 'stopped',
} as const satisfies Record<JobPreviewView['status'], StatusGlyphState>

/** The word an untitled job's dock row leads with (council round 8 C3); only live jobs sit in the dock. */
const DOCK_LABEL_KEY = {
  running: 'previewStateRunning',
  stopping: 'previewStateStopping',
  completed: undefined,
  failed: undefined,
  killed: undefined,
} as const satisfies Record<JobPreviewView['status'], BackgroundJobsKey | undefined>

/** Mounted only while the card is open: collapsing stops the stream, and the Host coalesces its frames. */
const JobOutput = (props: {
  readonly jobs: JobsClient
  readonly jobId: string
  readonly owner: string | undefined
  readonly live: boolean
  readonly t: BackgroundJobsTranslate
}): JSX.Element => {
  const { jobs, jobId, owner, t } = props
  // SAFETY: ids come from the Host roster row this card renders.
  useEffect(() => jobs.observe(owner as SessionId | undefined, jobId as JobId), [jobs, owner, jobId])
  const read = useCallback(() => jobs.state.getSnapshot().observed[jobId], [jobs, jobId])
  const observed = useSyncExternalStore(useJobsSubscribe(jobs), read)
  const pane = useRef<HTMLPreElement>(null)
  const pinned = useRef(true)
  const text = observed?.text ?? ''
  useLayoutEffect(() => {
    const element = pane.current
    if (element !== null && pinned.current) element.scrollTop = element.scrollHeight
  }, [text])
  if (observed?.error !== undefined)
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('previewOutputFailed', { error: observed.error })}</AlertDescription>
      </Alert>
    )
  if (text === '') return <p className="dshx:text-muted-foreground">{t(props.live ? 'noOutputYet' : 'outputUnavailable')}</p>
  return (
    <pre
      ref={pane}
      data-dshfiles-live-preview-output=""
      className="dshx:m-0 dshx:max-h-48 dshx:overflow-auto dshx:font-mono! dshx:text-xs dshx:break-words dshx:whitespace-pre-wrap dshx:text-muted-foreground"
      onScroll={event => {
        const element = event.currentTarget
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24
      }}
    >
      {observed?.gapBefore === true ? `${t('previewOutputGap')}\n` : ''}
      {text}
    </pre>
  )
}

const StopControl = (props: { readonly jobId: string; readonly status: JobPreviewView['status']; readonly t: BackgroundJobsTranslate }): JSX.Element => {
  const api = useApi(backgroundJobsApi)
  const t = props.t
  const [armed, setArmed] = useState(false)
  const stop = useMutation({ mutationFn: () => api.kill({ jobId: props.jobId, confirm: true }), onSettled: () => setArmed(false) })
  return (
    <>
      {armed ? (
        <Button size="xs" variant="ghost" className="dshx:shrink" onClick={() => setArmed(false)}>
          {t('stopCancel')}
        </Button>
      ) : null}
      <Button
        size="xs"
        variant={armed ? 'destructive' : 'outline'}
        className="dshx:shrink"
        disabled={stop.isPending || props.status === 'stopping'}
        onClick={() => (armed ? stop.mutate() : setArmed(true))}
      >
        {t(armed ? 'stopConfirm' : 'stop')}
      </Button>
      {stop.isError ? <span className="dshx:basis-full dshx:text-destructive">{errorMessage(stop.error, t('stopFailed'))}</span> : null}
    </>
  )
}

const JobPreviewCard = (
  props: JobPreviewBindings & {
    readonly sessionId: string
    readonly jobId: string
    readonly seat: 'tool-card' | 'dock'
    readonly disclosure: { readonly expanded: boolean; readonly toggle: () => void }
  },
) => {
  const { jobs, t, sessionId, jobId, disclosure } = props
  const view = useJobView({ jobs, sessionId, jobId })
  const readTitle = useCallback(() => JobTitles.titleOf(jobId), [jobId])
  const title = useSyncExternalStore(JobTitles.subscribe, readTitle)
  const threadLabel = props.useThreadLabel()
  // A job the registry no longer holds (an earlier DSH process, or retention) has nothing live to show.
  if (view === undefined) return null
  const live = JobPreviewModel.isLive(view.status)
  // One home at a time (DESIGN.md, live work row): the dock above the composer while the job runs, this transcript
  // card once it has finished.
  if (props.seat === 'tool-card' && live) return null
  const open = disclosure.expanded
  // The call's description titles the job; the shell command it ran is the second line.
  const name = title ?? view.label
  const dock = props.seat === 'dock'
  // Council round 8 C3: in the dock an untitled job reads like a subagent row, a 13/500 state word ("Working", its glyph's name) then the command
  // in regular mono, so both rows share one grammar.
  const stateWord = dock && title === undefined ? DOCK_LABEL_KEY[view.status] : undefined
  return (
    <section
      aria-label={`${t('previewKind')}: ${name}`}
      className={cn(
        'dshx-root dshx:@container dshx:my-1 dshx:text-xs',
        props.seat === 'tool-card' && 'dshx:ml-1 dshx:overflow-hidden dshx:rounded-lg dshx:border dshx:border-border dshx:bg-background',
      )}
      data-dshfiles-live-preview="job"
      data-dshfiles-live-preview-seat={props.seat}
      data-job-id={view.id}
      data-state={view.status}
    >
      {/* glyph · description · muted command · elapsed · › (DESIGN.md, live work row) */}
      <ComposerRow
        icon={<StatusGlyph status={GLYPH[view.status]} decorative />}
        label={
          stateWord !== undefined ? (
            <span data-job-state="">{t(stateWord)}</span>
          ) : title === undefined ? (
            <span className="dshx:font-mono!">{view.label}</span>
          ) : (
            <span data-job-title="">{title}</span>
          )
        }
        meta={
          <>
            {title === undefined && stateWord === undefined ? null : (
              <span className={cn('dshx:min-w-0 dshx:truncate dshx:font-mono!', stateWord === undefined && 'dshx:@max-pane-narrow:hidden')} data-job-command="">
                {view.label}
              </span>
            )}
            <span className="dshx:flex-1" />
            {/* The glyph says the state; assistive technology hears it as a word (the label already says it in the dock). */}
            {stateWord === undefined ? (
              <span role="status" className="dshx:sr-only">
                {t(STATUS_KEY[view.status])}
              </span>
            ) : null}
            <Elapsed startedAt={view.startedAt} finishedAt={view.finishedAt} live={live} />
            <ChevronRightIcon aria-hidden className={cn('dshx:size-3.5 dshx:shrink-0 dshx:transition-transform', open && 'dshx:rotate-90')} />
          </>
        }
        expanded={open}
        onSelect={disclosure.toggle}
        selectLabel={t('previewToggle', { label: name })}
        variant={dock ? 'card' : 'plain'}
        // Council round 8 C3: the dock row ends like a subagent row's, with a worded link out and its arrow.
        actions={
          dock ? (
            <Button
              size="xs"
              variant="ghost"
              className="dshx:min-w-34 dshx:justify-end dshx:text-muted-foreground dshx:@max-pane-narrow:min-w-0"
              data-job-open-processes=""
              data-live-work-action=""
              onClick={props.openProcesses}
            >
              <span className="dshx:@max-pane-narrow:sr-only">{t('previewOpenProcesses')}</span>
              <ArrowUpRightIcon aria-hidden="true" />
            </Button>
          ) : undefined
        }
      >
        {open ? (
          <div className="dshx:flex dshx:flex-col dshx:gap-2 dshx:border-t dshx:border-border dshx:p-2">
            {view.detail === undefined ? null : <p className="dshx:text-muted-foreground">{view.detail}</p>}
            <JobOutput jobs={jobs} jobId={view.id} owner={view.owner} live={live} t={t} />
            <div className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-2">
              {view.owner === undefined ? null : view.owner === sessionId ? (
                <span className="dshx:min-w-0 dshx:truncate dshx:text-muted-foreground">{t('previewThisThread')}</span>
              ) : (
                <Button size="xs" variant="link" className="dshx:shrink" onClick={() => props.openThread(view.owner ?? sessionId)}>
                  {t('previewThread', { label: threadLabel(view.owner) })}
                </Button>
              )}
              <span className="dshx:flex-1" />
              <Button size="xs" variant="ghost" className="dshx:shrink" onClick={props.openProcesses}>
                {t('previewOpenProcesses')}
              </Button>
              {live ? <StopControl jobId={view.id} status={view.status} t={t} /> : null}
            </div>
          </div>
        ) : null}
      </ComposerRow>
    </section>
  )
}

/** The live preview under a tool card that started a background job; nothing for any other call. */
export const JobPreviewSection = (props: ToolCallSectionProps & JobPreviewBindings): JSX.Element | null => {
  const text = textOfResult(props.owner)
  const jobId = text === undefined ? undefined : JobPreviewModel.jobIdOfResult({ toolName: props.owner.toolName, text })
  const description = props.owner.phase === 'result' ? JobTitles.descriptionOf(props.owner.block.call?.argsRaw) : undefined
  // The native registry keeps only the command; this card sees the call, so it names the job for the strip too.
  useEffect(() => {
    if (jobId !== undefined && description !== undefined) JobTitles.remember(jobId, description)
  }, [jobId, description])
  return jobId === undefined ? null : <ToolCardPreview {...props} jobId={jobId} />
}

const ToolCardPreview = (props: ToolCallSectionProps & JobPreviewBindings & { readonly jobId: string }): JSX.Element => {
  const disclosure = props.owner.useDisclosure()
  return <JobPreviewCard {...props} seat="tool-card" disclosure={disclosure} />
}

const DockPreview = (props: JobPreviewBindings & { readonly sessionId: string; readonly jobId: string }): JSX.Element => {
  const [expanded, setExpanded] = useState(false)
  return <JobPreviewCard {...props} seat="dock" disclosure={{ expanded, toggle: () => setExpanded(open => !open) }} />
}

const ID_SEPARATOR = '\n'

/**
 * The thread's running jobs above the composer. A turn that ends folds its tool cards, and with them the card of a job
 * that is still running; this keeps that job in reach and clears as work ends. The id list is read as one string, so
 * output frames do not re-render the dock.
 */
export const JobPreviewDock = (props: JobPreviewBindings & { readonly sessionId: string }): JSX.Element | null => {
  const { jobs, sessionId } = props
  // SAFETY: the Session id comes from the dock slot.
  useEffect(() => jobs.watchRows(sessionId as SessionId), [jobs, sessionId])
  const read = useCallback(
    () =>
      (jobs.state.getSnapshot().rows[sessionId] ?? [])
        .filter(row => JobPreviewModel.isLive(row.status))
        .map(row => row.id)
        .join(ID_SEPARATOR),
    [jobs, sessionId],
  )
  const ids = useSyncExternalStore(useJobsSubscribe(jobs), read)
  const readSince = useCallback(
    () => Math.min(...(jobs.state.getSnapshot().rows[sessionId] ?? []).filter(row => JobPreviewModel.isLive(row.status)).map(row => row.startedAt)),
    [jobs, sessionId],
  )
  const since = useSyncExternalStore(useJobsSubscribe(jobs), readSince)
  // Two or more running jobs fold into one row (b:7rv2); the reader's choice holds while the thread is open.
  const [expanded, setExpanded] = useState(false)
  if (ids === '') return null
  const list = ids.split(ID_SEPARATOR)
  const folded = list.length >= 2
  return (
    <div
      aria-label={props.t('previewDock')}
      role="region"
      className="dshx-root dshx:mx-auto dshx:flex dshx:max-h-72 dshx:w-[calc(100%-var(--dsh-composer-side-clearance,0px)*2)] dshx:max-w-(--dsh-composer-card-max-width) dshx:flex-none dshx:flex-col dshx:overflow-y-auto"
      data-dshfiles-live-preview-dock="jobs"
    >
      {folded ? (
        <DockFoldRow
          expanded={expanded}
          onToggle={() => setExpanded(value => !value)}
          label={`${props.t('foldCountOther', { count: list.length })} ${props.t('foldActive')}`}
          since={Number.isFinite(since) ? since : undefined}
          longest={duration => props.t('foldLongest', { duration })}
        />
      ) : null}
      {!folded || expanded ? list.map(jobId => <DockPreview key={jobId} {...props} jobId={jobId} />) : null}
    </div>
  )
}

/** The dock's summary row: the running jobs as one line, its spinner and the oldest job's elapsed time. */
const DockFoldRow = (props: {
  readonly expanded: boolean
  readonly onToggle: () => void
  readonly label: string
  readonly since: number | undefined
  readonly longest: (duration: string) => string
}): JSX.Element => (
  <button
    type="button"
    aria-expanded={props.expanded}
    className="dshx:sticky dshx:top-0 dshx:z-10 dshx:my-1 dshx:flex dshx:h-8 dshx:w-full dshx:min-w-0 dshx:shrink-0 dshx:items-center dshx:gap-1.5 dshx:rounded-lg dshx:border dshx:border-border dshx:bg-background dshx:px-2 dshx:text-left dshx:text-xs dshx:hover:bg-accent dshx:pointer-coarse:h-11"
    data-dshfiles-live-preview-fold="jobs"
    onClick={props.onToggle}
  >
    <ChevronRightIcon aria-hidden className={cn('dshx:size-3.5 dshx:shrink-0 dshx:text-muted-foreground', props.expanded && 'dshx:rotate-90')} />
    <SquareTerminalIcon aria-hidden className="dshx:size-3.5 dshx:shrink-0 dshx:text-muted-foreground" />
    <span className="dshx:min-w-0 dshx:flex-1 dshx:truncate">{props.label}</span>
    {props.since === undefined ? null : <LiveElapsed since={props.since} active format={props.longest} className="dshx:shrink-0 dshx:text-muted-foreground" />}
    <StatusGlyph status="working" decorative />
  </button>
)
