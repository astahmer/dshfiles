/**
 * The Timeline tab: newest first along one connector line, each item behind a
 * 32px marker (the actor's avatar, or the event's glyph). A run of consecutive commits folds into one expandable row.
 */
import { Markdown } from '@dshfiles/plugin-ui/components/markdown'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import {
  CircleCheckIcon,
  CircleXIcon,
  EyeIcon,
  GitCommitHorizontalIcon,
  GitMergeIcon,
  GitPullRequestArrowIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  UploadIcon,
} from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { useMemo, useState, type ReactNode } from 'react'
import { ExternalLink } from './link-controls.js'
import { timelineItemTime, type Actor, type Commit, type PullRequestDetail, type TimelineEvent, type TimelineItem } from './model.js'
import { Avatar, ChecksGlyph, agoLong, plural, reviewVerb } from './presentation.js'
import { ViewLogic } from './view-logic.js'

const EVENT = {
  opened: { verb: 'opened this pull request', icon: <GitPullRequestArrowIcon aria-hidden className="dshx:size-4 dshx:text-success" /> },
  merged: { verb: 'merged this pull request', icon: <GitMergeIcon aria-hidden className="dshx:size-4 dshx:text-violet" /> },
  closed: { verb: 'closed this pull request', icon: <GitPullRequestClosedIcon aria-hidden className="dshx:size-4 dshx:text-destructive" /> },
  reopened: { verb: 'reopened this pull request', icon: <RotateCcwIcon aria-hidden className="dshx:size-4 dshx:text-success" /> },
  ready: { verb: 'marked this pull request ready for review', icon: <EyeIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" /> },
  draft: { verb: 'converted this pull request to a draft', icon: <GitPullRequestDraftIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" /> },
  'force-pushed': { verb: 'force-pushed the branch', icon: <UploadIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" /> },
  'review-requested': { verb: 'requested a review', icon: <EyeIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" /> },
} satisfies Record<TimelineEvent, { readonly verb: string; readonly icon: ReactNode }>

const Marker = (props: { readonly children: ReactNode }): JSX.Element => (
  <span className="dshx:relative dshx:z-10 dshx:flex dshx:size-8 dshx:shrink-0 dshx:items-center dshx:justify-center dshx:rounded-full dshx:border dshx:border-border dshx:bg-background">
    {props.children}
  </span>
)

const Who = (props: { readonly actor: Actor | null }): JSX.Element => (
  <span className="dshx:font-medium dshx:text-foreground">{props.actor?.login ?? 'ghost'}</span>
)

const When = (props: { readonly at: string; readonly url?: string }): JSX.Element =>
  props.url === undefined || props.url.length === 0 ? (
    <span className="dshx:text-muted-foreground">{agoLong(props.at)}</span>
  ) : (
    <ExternalLink href={props.url} className="dshx:text-muted-foreground">
      {agoLong(props.at)}
    </ExternalLink>
  )

const CommitLine = (props: { readonly commit: Commit; readonly url: string }): JSX.Element => (
  <li className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2 dshx:text-xs">
    <GitCommitHorizontalIcon aria-hidden className="dshx:size-3.5 dshx:shrink-0 dshx:text-muted-foreground" />
    <span className="dshx:min-w-0 dshx:flex-1 dshx:truncate dshx:font-medium">{props.commit.headline}</span>
    <ChecksGlyph checks={props.commit.checks} />
    <ExternalLink href={`${props.url}/commits/${props.commit.oid}`} className="dshx:shrink-0 dshx:font-mono! dshx:text-muted-foreground">
      {props.commit.shortOid}
    </ExternalLink>
    <span className="dshx:shrink-0 dshx:text-muted-foreground dshx:tabular-nums dshx:@max-pane-narrow:hidden">{agoLong(props.commit.committedAt)}</span>
  </li>
)

const CommitRun = (props: { readonly commits: readonly Commit[]; readonly url: string }): JSX.Element => {
  const [open, setOpen] = useState(props.commits.length <= 3)
  const authors = [...new Set(props.commits.map(commit => commit.author?.login ?? commit.authorName ?? 'someone'))]
  const shown = open ? props.commits : props.commits.slice(0, 1)
  return (
    <div className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-1 dshx:pt-1.5">
      <p className="dshx:text-xs dshx:text-muted-foreground">
        <span className="dshx:font-medium dshx:text-foreground">{authors.join(', ')}</span> added {plural(props.commits.length, 'commit')}
      </p>
      <ul className="dshx:flex dshx:flex-col dshx:gap-1">
        {shown.map(commit => (
          <CommitLine key={commit.oid} commit={commit} url={props.url} />
        ))}
      </ul>
      {props.commits.length > shown.length ? (
        <Button variant="ghost" size="xs" className="dshx:w-fit" onClick={() => setOpen(true)}>
          Show {plural(props.commits.length - shown.length, 'more commit')}
        </Button>
      ) : null}
    </div>
  )
}

const ItemBody = (props: { readonly item: Exclude<TimelineItem, { readonly kind: 'commit' }> }): JSX.Element => {
  const { item } = props
  if (item.kind === 'event')
    return (
      <p className="dshx:pt-2 dshx:text-xs dshx:text-muted-foreground">
        <Who actor={item.actor} /> {EVENT[item.event].verb}
        {item.subject === null ? '' : ` from ${item.subject}`} · <When at={item.at} />
      </p>
    )
  const verb = item.kind === 'comment' ? 'commented' : reviewVerb(item.state)
  return (
    <div className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-1.5 dshx:pt-1.5">
      <p className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-x-1 dshx:text-xs dshx:text-muted-foreground">
        <Who actor={item.author} /> {verb}
        {item.kind === 'review' && item.comments > 0 ? ` with ${plural(item.comments, 'line comment')}` : ''} · <When at={item.at} url={item.url} />
      </p>
      {ViewLogic.githubMarkdown(item.body).length === 0 ? null : (
        <div className="dshx:min-w-0 dshx:rounded-md dshx:border dshx:border-border/60 dshx:px-3 dshx:py-2">
          <Markdown text={ViewLogic.githubMarkdown(item.body)} />
          {item.bodyTruncated ? (
            <p className="dshx:mt-1 dshx:text-xs dshx:text-muted-foreground">
              Continues on <ExternalLink href={item.url}>GitHub</ExternalLink>.
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}

const markerOf = (item: Exclude<TimelineItem, { readonly kind: 'commit' }>): ReactNode => {
  if (item.kind === 'event') return EVENT[item.event].icon
  if (item.kind === 'review' && item.state === 'APPROVED') return <CircleCheckIcon aria-hidden className="dshx:size-4 dshx:text-success" />
  if (item.kind === 'review' && item.state === 'CHANGES_REQUESTED') return <CircleXIcon aria-hidden className="dshx:size-4 dshx:text-destructive" />
  return item.author === null ? <MessageSquareIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" /> : <Avatar actor={item.author} size="lg" />
}

export const TimelineTab = (props: { readonly detail: PullRequestDetail }): JSX.Element => {
  const entries = useMemo(() => ViewLogic.timelineEntries(props.detail.timeline), [props.detail.timeline])
  if (entries.length === 0) return <p className="dshx:text-sm dshx:text-muted-foreground">No activity yet.</p>
  return (
    <div className="dshx:relative dshx:flex dshx:max-w-3xl dshx:flex-col">
      <span aria-hidden className="dshx:absolute dshx:top-4 dshx:bottom-4 dshx:left-[15px] dshx:w-px dshx:bg-border" />
      <ol className="dshx:flex dshx:flex-col dshx:gap-4" aria-label="Timeline, newest first">
        {entries.map((entry, index) => (
          <li
            key={
              entry.kind === 'commits'
                ? `commits-${entry.commits[0]?.oid ?? String(index)}`
                : `${entry.item.kind}-${timelineItemTime(entry.item)}-${String(index)}`
            }
            className="dshx:flex dshx:min-w-0 dshx:gap-3"
          >
            {entry.kind === 'commits' ? (
              <>
                <Marker>
                  <GitCommitHorizontalIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" />
                </Marker>
                <CommitRun commits={entry.commits} url={props.detail.url} />
              </>
            ) : entry.item.kind === 'commit' ? null : (
              <>
                <Marker>{markerOf(entry.item)}</Marker>
                <ItemBody item={entry.item} />
              </>
            )}
          </li>
        ))}
      </ol>
      {props.detail.timelineOmitted > 0 ? (
        <p className={cn('dshx:mt-4 dshx:pl-11 dshx:text-xs dshx:text-muted-foreground')}>
          {plural(props.detail.timelineOmitted, 'earlier item')} on <ExternalLink href={props.detail.url}>GitHub</ExternalLink>.
        </p>
      ) : null}
    </div>
  )
}
