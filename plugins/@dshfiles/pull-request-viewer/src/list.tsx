/**
 * The list's rows and groups: flat rows on hairline
 * separators, the state glyph in its tone (a conflict triangle on an open, conflicting pull request), `#n` and the
 * title, checks and review glyphs, the size once known, then author, repository, labels and age.
 */
import { DiffStat } from '@dshfiles/plugin-ui/components/diff-stat'
import { EyeIcon, PenLineIcon, UsersIcon } from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { memo, type ReactNode } from 'react'
import type { GroupKey, ListGroup } from './list-logic.js'
import type { PullRequestStats, PullRequestSummary } from './model.js'
import { Avatar, ChecksGlyph, LabelChip, ReviewGlyph, StateGlyph, ago, stateKindOf } from './presentation.js'

const GROUP_ICON = {
  authored: <PenLineIcon aria-hidden className="dshx:size-3.5" />,
  'review-requested': <EyeIcon aria-hidden className="dshx:size-3.5" />,
  others: <UsersIcon aria-hidden className="dshx:size-3.5" />,
} satisfies Record<GroupKey, ReactNode>

export const PullRequestRow = memo(
  (props: {
    readonly item: PullRequestSummary
    readonly stats: PullRequestStats | undefined
    readonly selected: boolean
    readonly showRepo: boolean
    readonly onSelect: (url: string) => void
  }): JSX.Element => {
    const { item, stats } = props
    const kind = stateKindOf(item.state, item.isDraft)
    const conflicting = item.state === 'OPEN' && !item.isDraft && stats?.mergeable === 'CONFLICTING'
    return (
      <li className="dshx:[content-visibility:auto] dshx:[contain-intrinsic-size:auto_3.5rem]">
        <button
          type="button"
          data-pull-request-row={item.url}
          aria-current={props.selected ? 'true' : undefined}
          onClick={() => props.onSelect(item.url)}
          className={cn(
            'dshx:@container dshx:flex dshx:w-full dshx:min-w-0 dshx:gap-2 dshx:rounded-md dshx:px-3 dshx:py-2.5 dshx:text-left dshx:hover:bg-accent/60 dshx:focus-visible:ring-2 dshx:focus-visible:ring-ring/50 dshx:focus-visible:outline-none',
            props.selected && 'dshx:bg-accent dshx:hover:bg-accent',
          )}
        >
          <span className="dshx:w-4 dshx:shrink-0 dshx:pt-0.5">
            <StateGlyph kind={kind} conflicting={conflicting} />
          </span>
          <span className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col dshx:gap-1">
            <span className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1.5">
              <span className="dshx:shrink-0 dshx:font-mono! dshx:text-xs dshx:text-muted-foreground dshx:tabular-nums">#{String(item.number)}</span>
              <span className="dshx:min-w-0 dshx:truncate dshx:text-sm">{item.title}</span>
              <ChecksGlyph checks={item.checks} />
              <ReviewGlyph decision={item.reviewDecision} />
              <span className="dshx:min-w-2 dshx:flex-1" />
              {stats === undefined ? null : (
                <DiffStat added={stats.additions} removed={stats.deletions} className="dshx:shrink-0 dshx:font-mono! dshx:@max-sm:hidden" />
              )}
            </span>
            <span className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1.5 dshx:text-[0.6875rem] dshx:text-muted-foreground">
              <Avatar actor={item.author} />
              <span className="dshx:max-w-32 dshx:shrink-0 dshx:truncate dshx:@max-xs:hidden">{item.author?.login ?? 'ghost'}</span>
              {props.showRepo ? <span className="dshx:min-w-0 dshx:truncate">{item.repo}</span> : null}
              <span className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-1 dshx:overflow-hidden dshx:@max-md:hidden">
                {item.labels.slice(0, 3).map(label => (
                  <LabelChip key={label.name} label={label} />
                ))}
                {item.labels.length > 3 ? <span>+{String(item.labels.length - 3)}</span> : null}
              </span>
              <span className="dshx:flex-1" />
              <span className="dshx:shrink-0 dshx:tabular-nums">{ago(item.updatedAt)}</span>
            </span>
          </span>
        </button>
      </li>
    )
  },
)

export const PullRequestGroups = (props: {
  readonly groups: readonly ListGroup[]
  readonly stats: ReadonlyMap<string, PullRequestStats>
  readonly selected: string | null
  readonly showRepo: boolean
  readonly onSelect: (url: string) => void
}): JSX.Element => (
  <div className="dshx:flex dshx:flex-col dshx:gap-4">
    {props.groups.map(group => (
      <section key={group.key} aria-label={group.label.length > 0 ? group.label : 'Pull requests'} className="dshx:flex dshx:flex-col dshx:gap-1">
        {group.label.length === 0 ? null : (
          <h3 className="dshx:flex dshx:items-center dshx:gap-1.5 dshx:px-3 dshx:text-xs dshx:font-medium dshx:text-muted-foreground/70">
            {GROUP_ICON[group.key]}
            {group.label}
            <span className="dshx:tabular-nums">{String(group.items.length)}</span>
            <span aria-hidden className="dshx:h-px dshx:flex-1 dshx:bg-border/60" />
          </h3>
        )}
        <ul className="dshx:flex dshx:flex-col">
          {group.items.map(item => (
            <PullRequestRow
              key={item.url}
              item={item}
              stats={props.stats.get(item.url)}
              selected={props.selected === item.url}
              showRepo={props.showRepo}
              onSelect={props.onSelect}
            />
          ))}
        </ul>
      </section>
    ))}
  </div>
)
