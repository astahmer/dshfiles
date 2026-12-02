/**
 * The Summary tab: reviewers with their verdict rings, assignees and labels,
 * the mergeability line, the description, the checks list (open when something failed) and the linked threads.
 */
import { Markdown } from '@dshfiles/plugin-ui/components/markdown'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dshfiles/plugin-ui/components/ui/collapsible'
import { ChevronRightIcon, CircleAlertIcon, GitMergeIcon, TriangleAlertIcon, UsersIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { useState, type ReactNode } from 'react'
import { LinkedThreads, ExternalLink } from './link-controls.js'
import type { Check, PullRequestDetail, Reviewer } from './model.js'
import { ViewLogic } from './view-logic.js'
import { Avatar, CheckStatusGlyph, checksSentence, checkStatusLabel, Hint, LabelChip, plural, reviewRingClass, reviewVerb } from './presentation.js'

const Row = (props: { readonly label: string; readonly children: ReactNode }): JSX.Element => (
  <div className="dshx:grid dshx:grid-cols-[6.5rem_1fr] dshx:items-start dshx:gap-2 dshx:text-sm dshx:@max-pane-narrow:grid-cols-1 dshx:@max-pane-narrow:gap-1">
    <span className="dshx:pt-0.5 dshx:text-xs dshx:text-muted-foreground">{props.label}</span>
    <div className="dshx:flex dshx:min-w-0 dshx:flex-wrap dshx:items-center dshx:gap-1.5">{props.children}</div>
  </div>
)

const reviewerLabel = (reviewer: Reviewer): string => {
  const verdict = reviewer.state === null ? 'review requested' : reviewVerb(reviewer.state)
  return `${reviewer.login}: ${verdict}${reviewer.stale ? ', before the latest commits' : ''}${reviewer.requested && reviewer.state !== null ? ', re-requested' : ''}`
}

const Reviewers = (props: { readonly reviewers: readonly Reviewer[] }): JSX.Element =>
  props.reviewers.length === 0 ? (
    <span className="dshx:text-xs dshx:text-muted-foreground">No reviewers</span>
  ) : (
    <ul className="dshx:flex dshx:flex-wrap dshx:items-center dshx:gap-x-3 dshx:gap-y-1.5">
      {props.reviewers.map(reviewer => (
        <li key={reviewer.login} className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1.5 dshx:text-xs">
          <Hint label={reviewerLabel(reviewer)}>
            {reviewer.kind === 'team' ? (
              <UsersIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" />
            ) : (
              <Avatar
                actor={{ login: reviewer.login, avatarUrl: reviewer.avatarUrl }}
                size="md"
                className={cn(
                  'dshx:ring-2 dshx:ring-offset-1 dshx:ring-offset-background',
                  reviewRingClass(reviewer.state),
                  reviewer.stale && 'dshx:opacity-40',
                )}
              />
            )}
          </Hint>
          <span className="dshx:truncate">{reviewer.login}</span>
        </li>
      ))}
    </ul>
  )

/** What GitHub says about merging, as one sentence with what to do. */
const mergeSentence = (detail: PullRequestDetail): { readonly text: string; readonly tone: 'ok' | 'warn' | 'bad' } | null => {
  if (detail.state !== 'OPEN') return null
  if (detail.mergeable === 'CONFLICTING') return { text: 'This branch has conflicts with the base branch; resolve them before merging.', tone: 'bad' }
  switch (detail.mergeStateStatus) {
    case 'CLEAN':
      return { text: 'Ready to merge: no conflicts, and every requirement is met.', tone: 'ok' }
    case 'BEHIND':
      return { text: `This branch is behind ${detail.baseRefName}; update it before merging.`, tone: 'warn' }
    case 'BLOCKED':
      return { text: 'Merging is blocked by a required review or check.', tone: 'warn' }
    case 'UNSTABLE':
      return { text: 'Mergeable, but some checks are not passing.', tone: 'warn' }
    case 'DRAFT':
      return { text: 'Draft: mark it ready for review on GitHub before merging.', tone: 'warn' }
    default:
      return null
  }
}

const duration = (check: Check): string | null => {
  if (check.startedAt === null || check.completedAt === null) return null
  const seconds = Math.max(0, Math.round((Date.parse(check.completedAt) - Date.parse(check.startedAt)) / 1000))
  if (Number.isNaN(seconds)) return null
  return seconds < 60 ? `${String(seconds)}s` : `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`
}

const CHECK_ORDER = { failure: 0, 'action-required': 1, pending: 2, cancelled: 3, success: 4, neutral: 5, skipped: 6 } satisfies Record<Check['status'], number>

export const ChecksList = (props: { readonly detail: PullRequestDetail }): JSX.Element => {
  const failing = props.detail.checkList.some(check => check.status === 'failure')
  const [open, setOpen] = useState(failing)
  const checks = [...props.detail.checkList].sort((left, right) => CHECK_ORDER[left.status] - CHECK_ORDER[right.status] || left.name.localeCompare(right.name))
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="dshx:flex dshx:flex-col dshx:gap-1.5">
      <CollapsibleTrigger className="dshx:flex dshx:items-center dshx:gap-1.5 dshx:text-left dshx:text-xs dshx:font-medium dshx:text-muted-foreground dshx:hover:text-foreground">
        <ChevronRightIcon aria-hidden className={cn('dshx:size-3.5 dshx:transition-transform', open && 'dshx:rotate-90')} />
        Checks ({String(props.detail.checksTotal)}) · {checksSentence(props.detail.checks)}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {checks.length === 0 ? (
          <p className="dshx:text-xs dshx:text-muted-foreground">No checks ran on the head commit.</p>
        ) : (
          <ul className="dshx:flex dshx:flex-col dshx:divide-y dshx:divide-border/60 dshx:rounded-md dshx:border dshx:border-border/60">
            {checks.map((check, index) => (
              <li key={`${check.name}-${String(index)}`} className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2 dshx:px-2.5 dshx:py-1.5 dshx:text-xs">
                <CheckStatusGlyph status={check.status} />
                <span className="dshx:min-w-0 dshx:flex-1 dshx:truncate">
                  {check.workflow === null ? null : <span className="dshx:text-muted-foreground">{check.workflow} / </span>}
                  {check.name}
                  {check.description === null ? null : <span className="dshx:text-muted-foreground"> · {check.description}</span>}
                </span>
                {check.required ? <span className="dshx:shrink-0 dshx:text-muted-foreground dshx:@max-pane-narrow:hidden">Required</span> : null}
                <span className="dshx:shrink-0 dshx:text-muted-foreground dshx:tabular-nums dshx:@max-pane-narrow:hidden">
                  {duration(check) ?? checkStatusLabel(check.status)}
                </span>
                {check.url === null ? null : (
                  <ExternalLink
                    href={check.url}
                    className="dshx:shrink-0 dshx:text-muted-foreground dshx:hover:text-foreground"
                    label={`Details of ${check.name}`}
                  >
                    Details
                  </ExternalLink>
                )}
              </li>
            ))}
          </ul>
        )}
        {props.detail.checksTotal > checks.length ? (
          <p className="dshx:mt-1 dshx:text-xs dshx:text-muted-foreground">
            {plural(props.detail.checksTotal - checks.length, 'more check')} on <ExternalLink href={`${props.detail.url}/checks`}>GitHub</ExternalLink>.
          </p>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  )
}

export const SummaryTab = (props: { readonly detail: PullRequestDetail; readonly showLinkedThreads: boolean }): JSX.Element => {
  const { detail } = props
  const merge = mergeSentence(detail)
  return (
    <div className="dshx:flex dshx:flex-col dshx:gap-5">
      <div className="dshx:flex dshx:flex-col dshx:gap-2">
        <Row label="Reviewers">
          <Reviewers reviewers={detail.reviewers} />
        </Row>
        {detail.assignees.length === 0 ? null : (
          <Row label="Assignees">
            {detail.assignees.map(assignee => (
              <span key={assignee.login} className="dshx:inline-flex dshx:items-center dshx:gap-1 dshx:text-xs">
                <Avatar actor={assignee} size="md" /> {assignee.login}
              </span>
            ))}
          </Row>
        )}
        {detail.labels.length === 0 ? null : (
          <Row label="Labels">
            {detail.labels.map(label => (
              <LabelChip key={label.name} label={label} />
            ))}
          </Row>
        )}
        {detail.unresolvedThreads === 0 ? null : (
          <Row label="Conversations">
            <span className="dshx:inline-flex dshx:items-center dshx:gap-1 dshx:text-xs dshx:text-warning">
              <CircleAlertIcon aria-hidden className="dshx:size-3.5" /> {plural(detail.unresolvedThreads, 'unresolved review thread')}
            </span>
          </Row>
        )}
      </div>
      {merge === null ? null : (
        <p
          className={cn(
            'dshx:flex dshx:items-start dshx:gap-2 dshx:rounded-md dshx:border dshx:px-3 dshx:py-2 dshx:text-xs',
            merge.tone === 'ok' && 'dshx:border-success/40 dshx:bg-success/10',
            merge.tone === 'warn' && 'dshx:border-warning/40 dshx:bg-warning/10',
            merge.tone === 'bad' && 'dshx:border-destructive/40 dshx:bg-destructive/10',
          )}
        >
          {merge.tone === 'ok' ? (
            <GitMergeIcon aria-hidden className="dshx:mt-px dshx:size-3.5 dshx:shrink-0 dshx:text-success" />
          ) : (
            <TriangleAlertIcon
              aria-hidden
              className={cn('dshx:mt-px dshx:size-3.5 dshx:shrink-0', merge.tone === 'bad' ? 'dshx:text-destructive' : 'dshx:text-warning')}
            />
          )}
          <span>
            {merge.text} Merge on <ExternalLink href={detail.url}>GitHub</ExternalLink>.
          </span>
        </p>
      )}
      <section aria-label="Description" className="dshx:min-w-0">
        {ViewLogic.githubMarkdown(detail.body).length === 0 ? (
          <p className="dshx:text-sm dshx:text-muted-foreground dshx:italic">No description provided.</p>
        ) : (
          <Markdown text={ViewLogic.githubMarkdown(detail.body)} variant="body" />
        )}
        {detail.bodyTruncated ? (
          <p className="dshx:mt-2 dshx:text-xs dshx:text-muted-foreground">
            The description continues on <ExternalLink href={detail.url}>GitHub</ExternalLink>.
          </p>
        ) : null}
      </section>
      <ChecksList detail={detail} />
      {props.showLinkedThreads ? <LinkedThreads url={detail.url} /> : null}
    </div>
  )
}
