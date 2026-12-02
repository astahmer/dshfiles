/**
 * One pull request, the same component on the Pull requests page and in a thread's Pull request view: crumbs
 * (repository, the number in its state tone), title, author and age, `base ← head`,
 * size, then Summary, Timeline and Code. Read-only: merging and reviewing stay on GitHub, one click away.
 */
import { DiffStat } from '@dshfiles/plugin-ui/components/diff-stat'
import { LoadError } from '@dshfiles/plugin-ui/components/load-error'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Skeleton } from '@dshfiles/plugin-ui/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@dshfiles/plugin-ui/components/ui/tabs'
import { useCopyFeedback } from '@dshfiles/plugin-ui/hooks/copy-feedback'
import { ArrowLeftIcon, CheckIcon, CopyIcon, FileDiffIcon, LockIcon, RefreshCwIcon, TriangleAlertIcon, UnlinkIcon, XIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { errorMessage } from '@dshfiles/plugin-ui/query'
import { useState } from 'react'
import { CodeTab } from './detail-code.js'
import { SummaryTab } from './detail-summary.js'
import { TimelineTab } from './detail-timeline.js'
import { ExternalLink, LinkToThreadPicker, OpenOnGitHub } from './link-controls.js'
import { PullRequestUrl } from './model.js'
import { Avatar, ChecksGlyph, Hint, StateBadge, agoLong, checksSentence, plural, stateKindOf, stateToneClass } from './presentation.js'
import { useDetail, useLinkMutations, useStartThread } from './queries.js'
import { StartThreadMenu, workspaceKind } from './start-thread-menu.js'
import { useViewerServices } from './services.js'

export type DetailTab = 'summary' | 'timeline' | 'code'

/** Where the detail shows: beside the page's list, or in a thread's Pull request view. */
export type DetailContext =
  | { readonly kind: 'page'; readonly onClose: () => void }
  | { readonly kind: 'thread'; readonly sessionId: string; readonly onBack?: (() => void) | undefined }

const CopyButton = (props: { readonly text: string; readonly label: string; readonly className?: string }): JSX.Element => {
  const { copied, copy } = useCopyFeedback()
  return (
    <Button variant="ghost" size="icon-xs" className={props.className} aria-label={copied ? 'Copied' : props.label} onClick={() => void copy(props.text)}>
      {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
    </Button>
  )
}

const UnlinkFromThread = (props: { readonly sessionId: string; readonly url: string; readonly onUnlinked?: (() => void) | undefined }): JSX.Element | null => {
  const services = useViewerServices()
  const { unlink } = useLinkMutations()
  if (services.links === undefined) return null
  return (
    <Button
      variant="ghost"
      size="sm"
      className="dshx:h-7 dshx:shrink dshx:px-2 dshx:text-xs"
      disabled={unlink.isPending}
      onClick={() => unlink.mutate({ sessionId: props.sessionId, url: props.url }, { onSuccess: () => props.onUnlinked?.() })}
    >
      <UnlinkIcon aria-hidden /> <span className="dshx:@max-pane-narrow:sr-only">Unlink</span>
    </Button>
  )
}

export const PullRequestDetailPanel = (props: { readonly url: string; readonly context: DetailContext; readonly initialTab?: DetailTab }): JSX.Element => {
  const { query, refresh, refreshing } = useDetail(props.url)
  const [tab, setTab] = useState<DetailTab>(props.initialTab ?? 'summary')
  const startThread = useStartThread()
  const target = PullRequestUrl.parse(props.url)
  const detail = query.data
  const kind = detail === undefined ? undefined : stateKindOf(detail.state, detail.isDraft)
  const close =
    props.context.kind === 'page' ? (
      <Button variant="ghost" size="icon-sm" aria-label="Close pull request" onClick={props.context.onClose}>
        <XIcon aria-hidden />
      </Button>
    ) : props.context.onBack === undefined ? null : (
      <Button variant="ghost" size="sm" className="dshx:h-7 dshx:shrink dshx:px-2 dshx:text-xs" onClick={props.context.onBack}>
        <ArrowLeftIcon aria-hidden /> <span className="dshx:@max-pane-narrow:sr-only">Pull requests</span>
      </Button>
    )

  return (
    <section
      aria-label={detail === undefined ? 'Pull request' : `Pull request ${detail.repo}#${String(detail.number)}`}
      data-pull-request-detail={props.url}
      className="dshx-root dshx:@container dshx:flex dshx:min-h-0 dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-3"
    >
      <header className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-1.5">
        <div className="dshx:flex dshx:h-7 dshx:min-w-0 dshx:items-center dshx:gap-1">
          {props.context.kind === 'thread' ? close : null}
          <ExternalLink
            href={`https://github.com/${target?.repo ?? ''}`}
            className="dshx:min-w-0 dshx:truncate dshx:text-xs dshx:font-medium dshx:text-muted-foreground"
          >
            {target?.repo ?? props.url}
          </ExternalLink>
          <ExternalLink
            href={props.url}
            label="Open on GitHub"
            className={cn('dshx:shrink-0 dshx:font-mono! dshx:text-xs dshx:font-medium', kind === undefined ? '' : stateToneClass(kind))}
          >
            #{String(target?.number ?? '')}
          </ExternalLink>
          {detail?.isPrivate === true ? (
            <Hint label="Private repository">
              <LockIcon aria-hidden className="dshx:size-3 dshx:text-muted-foreground" />
            </Hint>
          ) : null}
          <span className="dshx:min-w-2 dshx:flex-1" />
          {detail === undefined ? null : (
            <StartThreadMenu
              url={props.url}
              headRefName={detail.headRefName}
              pending={startThread.isPending}
              onStart={chosen => startThread.mutate({ url: props.url, projectId: chosen.projectId })}
            />
          )}
          {props.context.kind === 'page' ? (
            <LinkToThreadPicker url={props.url} compact />
          ) : (
            <UnlinkFromThread sessionId={props.context.sessionId} url={props.url} onUnlinked={props.context.onBack} />
          )}
          <OpenOnGitHub url={props.url} compact />
          <CopyButton text={props.url} label="Copy link" />
          <Button variant="ghost" size="icon-xs" aria-label="Refresh" disabled={refreshing || query.isFetching} onClick={() => void refresh()}>
            <RefreshCwIcon aria-hidden className={cn((refreshing || query.isFetching) && 'dshx:animate-spin')} />
          </Button>
          {props.context.kind === 'page' ? close : null}
        </div>
        {startThread.isError ? (
          <div
            role="alert"
            className="dshx:flex dshx:items-start dshx:gap-2 dshx:rounded-md dshx:border dshx:border-destructive/40 dshx:bg-destructive/10 dshx:px-3 dshx:py-2 dshx:text-xs"
          >
            <TriangleAlertIcon aria-hidden className="dshx:mt-px dshx:size-3.5 dshx:shrink-0 dshx:text-destructive" />
            <span className="dshx:min-w-0 dshx:flex-1">{errorMessage(startThread.error, 'The thread did not start.')}</span>
            <Button variant="ghost" size="xs" className="dshx:shrink" onClick={() => startThread.reset()}>
              Dismiss
            </Button>
          </div>
        ) : startThread.isSuccess ? (
          <p role="status" className="dshx:text-xs dshx:text-muted-foreground">
            Started a thread in a new {workspaceKind(startThread.data.vcs)} from <span className="dshx:font-mono!">{startThread.data.base}</span>
            {startThread.data.linked ? ', linked to this pull request.' : '.'}
          </p>
        ) : null}
        {detail === undefined ? null : (
          <>
            <h2 className="dshx:text-base dshx:leading-snug dshx:font-semibold dshx:break-words">{detail.title}</h2>
            <div className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-x-2 dshx:gap-y-1 dshx:text-xs dshx:text-muted-foreground">
              {kind === undefined ? null : <StateBadge kind={kind} />}
              <span className="dshx:inline-flex dshx:min-w-0 dshx:items-center dshx:gap-1">
                <Avatar actor={detail.author} size="md" />
                <span className="dshx:truncate dshx:font-medium dshx:text-foreground">{detail.author?.login ?? 'ghost'}</span>
              </span>
              <span>
                {detail.state === 'MERGED' && detail.mergedAt !== null ? `merged ${agoLong(detail.mergedAt)}` : `updated ${agoLong(detail.updatedAt)}`}
              </span>
            </div>
            <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2 dshx:text-xs dshx:text-muted-foreground">
              <span className="dshx:inline-flex dshx:min-w-0 dshx:items-center dshx:gap-1 dshx:font-mono!">
                <span className="dshx:max-w-[35%] dshx:shrink-0 dshx:truncate">{detail.baseRefName}</span>
                <span aria-label="from">←</span>
                <span className="dshx:truncate">{detail.headRepo === null ? detail.headRefName : `${detail.headRepo}:${detail.headRefName}`}</span>
              </span>
              <CopyButton text={detail.headRefName} label="Copy branch name" className="dshx:shrink-0" />
              <span className="dshx:flex-1" />
              <span className="dshx:inline-flex dshx:shrink-0 dshx:items-center dshx:gap-1">
                <FileDiffIcon aria-hidden className="dshx:size-3.5" /> {plural(detail.changedFiles, 'file')}
              </span>
              <DiffStat added={detail.additions} removed={detail.deletions} className="dshx:shrink-0" />
            </div>
          </>
        )}
      </header>
      {query.isPending ? (
        <div className="dshx:flex dshx:flex-col dshx:gap-2" aria-label="Loading pull request">
          <Skeleton className="dshx:h-5 dshx:w-3/4" />
          <Skeleton className="dshx:h-4 dshx:w-1/2" />
          <Skeleton className="dshx:h-40 dshx:w-full" />
        </div>
      ) : query.isError ? (
        <LoadError
          subject="This pull request"
          error={query.error}
          sentence={errorMessage(query.error, 'This pull request did not load.')}
          onRetry={() => void query.refetch()}
          actions={
            <Button asChild variant="outline" size="sm">
              <a href={props.url} target="_blank" rel="noreferrer">
                Open on GitHub
              </a>
            </Button>
          }
        />
      ) : (
        <Tabs
          value={tab}
          onValueChange={value => {
            if (value === 'summary' || value === 'timeline' || value === 'code') setTab(value)
          }}
          className="dshx:flex dshx:min-h-0 dshx:flex-1 dshx:flex-col dshx:gap-3"
        >
          <div className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-x-3 dshx:gap-y-2">
            <TabsList aria-label="Pull request views">
              <TabsTrigger value="summary">Summary</TabsTrigger>
              <TabsTrigger value="timeline">Timeline</TabsTrigger>
              <TabsTrigger value="code">Code</TabsTrigger>
            </TabsList>
            <span className="dshx:inline-flex dshx:min-w-0 dshx:items-center dshx:gap-1.5 dshx:text-xs dshx:text-muted-foreground">
              <ChecksGlyph checks={query.data.checks} />
              <span className="dshx:truncate">{checksSentence(query.data.checks)}</span>
            </span>
          </div>
          <TabsContent value="summary" className="dshx:min-h-0 dshx:flex-1 dshx:overflow-y-auto">
            <SummaryTab detail={query.data} showLinkedThreads={props.context.kind === 'page'} />
          </TabsContent>
          <TabsContent value="timeline" className="dshx:min-h-0 dshx:flex-1 dshx:overflow-y-auto">
            <TimelineTab detail={query.data} />
          </TabsContent>
          <TabsContent value="code" className="dshx:flex dshx:min-h-0 dshx:flex-1 dshx:flex-col">
            <CodeTab detail={query.data} />
          </TabsContent>
        </Tabs>
      )}
    </section>
  )
}
