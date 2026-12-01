/**
 * The viewer's visual vocabulary: one glyph
 * and tone per state (open success, draft muted, merged violet, closed destructive), check and review glyphs, avatars
 * and label chips. Colours are the kit's semantic tones; only a label chip paints GitHub's own label colour.
 */
import { relativeTime } from '@deepseek-ai/dsh-client-ui-primitives'
import { Badge } from '@dshfiles/plugin-ui/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleSlashIcon,
  CircleXIcon,
  GitMergeIcon,
  GitPullRequestArrowIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  LoaderCircleIcon,
  OctagonXIcon,
  TriangleAlertIcon,
  UserCheckIcon,
  UserRoundIcon,
  UserRoundXIcon,
} from '@dshfiles/plugin-ui/icons'
import { cn } from '@dshfiles/plugin-ui/lib/utils'
import { useState, type ReactNode } from 'react'
import type { Actor, CheckStatus, ChecksRollup, Label, PullRequestState, ReviewDecision, ReviewState } from './model.js'

export type StateKind = 'open' | 'draft' | 'merged' | 'closed'

export const stateKindOf = (state: PullRequestState, isDraft: boolean): StateKind =>
  state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : isDraft ? 'draft' : 'open'

const STATE = {
  open: { label: 'Open', tone: 'dshx:text-success', badge: 'dshx:bg-success/15 dshx:text-success', Icon: GitPullRequestArrowIcon },
  draft: { label: 'Draft', tone: 'dshx:text-muted-foreground', badge: 'dshx:bg-muted dshx:text-muted-foreground', Icon: GitPullRequestDraftIcon },
  merged: { label: 'Merged', tone: 'dshx:text-violet', badge: 'dshx:bg-violet/15 dshx:text-violet', Icon: GitMergeIcon },
  closed: { label: 'Closed', tone: 'dshx:text-destructive', badge: 'dshx:bg-destructive/15 dshx:text-destructive', Icon: GitPullRequestClosedIcon },
} satisfies Record<StateKind, { readonly label: string; readonly tone: string; readonly badge: string; readonly Icon: typeof GitMergeIcon }>

export const stateLabel = (kind: StateKind): string => STATE[kind].label
export const stateToneClass = (kind: StateKind): string => STATE[kind].tone

/** The state glyph, with a conflict triangle on an open, conflicting pull request. */
export const StateGlyph = (props: { readonly kind: StateKind; readonly conflicting?: boolean; readonly className?: string }): JSX.Element => {
  const { Icon, tone, label } = STATE[props.kind]
  return (
    <span className={cn('dshx:relative dshx:inline-flex dshx:shrink-0', props.className)}>
      <Icon aria-label={label} role="img" className={cn('dshx:size-4', tone)} />
      {props.conflicting === true ? (
        <TriangleAlertIcon
          aria-label="Conflicts"
          role="img"
          className="dshx:absolute dshx:-right-1 dshx:-bottom-1 dshx:size-2.5 dshx:fill-background dshx:text-destructive"
        />
      ) : null}
    </span>
  )
}

export const StateBadge = (props: { readonly kind: StateKind }): JSX.Element => {
  const { Icon, badge, label } = STATE[props.kind]
  return (
    <Badge variant="muted" className={cn('dshx:gap-1', badge)}>
      <Icon aria-hidden /> {label}
    </Badge>
  )
}

const ROLLUP = {
  passing: { label: 'Checks passing', sentence: 'All checks have passed', node: <CircleCheckIcon aria-hidden className="dshx:size-3.5 dshx:text-success" /> },
  failing: {
    label: 'Checks failing',
    sentence: 'Some checks were not successful',
    node: <CircleXIcon aria-hidden className="dshx:size-3.5 dshx:text-destructive" />,
  },
  pending: {
    label: 'Checks running',
    sentence: 'Some checks haven’t completed yet',
    node: <CircleDotIcon aria-hidden className="dshx:size-3.5 dshx:text-warning" />,
  },
} satisfies Record<NonNullable<ChecksRollup>, { readonly label: string; readonly sentence: string; readonly node: ReactNode }>

export const checksSentence = (checks: ChecksRollup): string => (checks === null ? 'No checks' : ROLLUP[checks].sentence)

/** A tooltip around a glyph; the label is also the glyph's accessible name. */
export const Hint = (props: { readonly label: string; readonly children: ReactNode; readonly className?: string }): JSX.Element => (
  <Tooltip>
    <TooltipTrigger asChild>
      <span role="img" aria-label={props.label} className={cn('dshx:inline-flex dshx:shrink-0 dshx:items-center', props.className)}>
        {props.children}
      </span>
    </TooltipTrigger>
    <TooltipContent>{props.label}</TooltipContent>
  </Tooltip>
)

export const ChecksGlyph = (props: { readonly checks: ChecksRollup }): JSX.Element | null =>
  props.checks === null ? null : <Hint label={ROLLUP[props.checks].label}>{ROLLUP[props.checks].node}</Hint>

const DECISION = {
  APPROVED: { label: 'Approved', node: <UserCheckIcon aria-hidden className="dshx:size-3.5 dshx:text-success" /> },
  CHANGES_REQUESTED: { label: 'Changes requested', node: <UserRoundXIcon aria-hidden className="dshx:size-3.5 dshx:text-warning" /> },
  REVIEW_REQUIRED: { label: 'Awaiting review', node: <UserRoundIcon aria-hidden className="dshx:size-3.5 dshx:text-muted-foreground" /> },
} satisfies Record<NonNullable<ReviewDecision>, { readonly label: string; readonly node: ReactNode }>

export const reviewDecisionLabel = (decision: ReviewDecision): string => (decision === null ? 'No review decision' : DECISION[decision].label)

export const ReviewGlyph = (props: { readonly decision: ReviewDecision }): JSX.Element | null =>
  props.decision === null ? null : <Hint label={DECISION[props.decision].label}>{DECISION[props.decision].node}</Hint>

const CHECK = {
  pending: { label: 'Still running', node: <LoaderCircleIcon aria-hidden className="dshx:size-4 dshx:animate-spin dshx:text-warning" /> },
  'action-required': { label: 'Awaiting action', node: <CircleDotIcon aria-hidden className="dshx:size-4 dshx:text-warning" /> },
  success: { label: 'Passed', node: <CircleCheckIcon aria-hidden className="dshx:size-4 dshx:text-success" /> },
  failure: { label: 'Failed', node: <CircleXIcon aria-hidden className="dshx:size-4 dshx:text-destructive" /> },
  cancelled: { label: 'Cancelled', node: <OctagonXIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" /> },
  skipped: { label: 'Skipped', node: <CircleSlashIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" /> },
  neutral: { label: 'Neutral', node: <CircleDashedIcon aria-hidden className="dshx:size-4 dshx:text-muted-foreground" /> },
} satisfies Record<CheckStatus, { readonly label: string; readonly node: ReactNode }>

export const checkStatusLabel = (status: CheckStatus): string => CHECK[status].label

export const CheckStatusGlyph = (props: { readonly status: CheckStatus }): JSX.Element => (
  <Hint label={CHECK[props.status].label}>{CHECK[props.status].node}</Hint>
)

const REVIEW_STATE = {
  APPROVED: { verb: 'approved', ring: 'dshx:ring-success' },
  CHANGES_REQUESTED: { verb: 'requested changes', ring: 'dshx:ring-destructive' },
  COMMENTED: { verb: 'reviewed', ring: 'dshx:ring-border' },
  DISMISSED: { verb: 'review dismissed', ring: 'dshx:ring-muted-foreground' },
  PENDING: { verb: 'is reviewing', ring: 'dshx:ring-border' },
} satisfies Record<ReviewState, { readonly verb: string; readonly ring: string }>

export const reviewVerb = (state: ReviewState): string => REVIEW_STATE[state].verb
export const reviewRingClass = (state: ReviewState | null): string => (state === null ? 'dshx:ring-border' : REVIEW_STATE[state].ring)

/** A GitHub avatar; the initials stand in when the image cannot load (offline, or a blocked image host). */
export const Avatar = (props: { readonly actor: Actor | null; readonly size?: 'sm' | 'md' | 'lg'; readonly className?: string }): JSX.Element => {
  const [failed, setFailed] = useState(false)
  const login = props.actor?.login ?? 'ghost'
  const size = props.size === 'lg' ? 'dshx:size-8' : props.size === 'md' ? 'dshx:size-5' : 'dshx:size-3.5'
  const pixels = props.size === 'lg' ? 64 : 40
  const url = props.actor?.avatarUrl ?? null
  if (url === null || failed)
    return (
      <span
        aria-hidden
        className={cn(
          'dshx:inline-flex dshx:shrink-0 dshx:items-center dshx:justify-center dshx:rounded-full dshx:bg-muted dshx:text-[0.5rem] dshx:font-semibold dshx:text-muted-foreground dshx:uppercase',
          size,
          props.className,
        )}
      >
        {login.slice(0, props.size === 'lg' ? 2 : 1)}
      </span>
    )
  return (
    <img
      alt=""
      aria-hidden
      loading="lazy"
      src={`${url}${url.includes('?') ? '&' : '?'}s=${String(pixels)}`}
      onError={() => setFailed(true)}
      className={cn('dshx:shrink-0 dshx:rounded-full dshx:bg-muted', size, props.className)}
    />
  )
}

/** A label chip in GitHub's own colour, readable on both schemes. */
export const LabelChip = (props: { readonly label: Label }): JSX.Element => {
  const color = /^[0-9a-f]{6}$/iu.test(props.label.color) ? `#${props.label.color}` : undefined
  return (
    <span
      className="dshx:inline-flex dshx:max-w-40 dshx:shrink-0 dshx:items-center dshx:gap-1 dshx:truncate dshx:rounded-full dshx:border dshx:border-border dshx:px-1.5 dshx:text-[0.6875rem] dshx:leading-4"
      style={color === undefined ? undefined : { borderColor: `${color}88`, backgroundColor: `${color}22` }}
    >
      <span
        aria-hidden
        className="dshx:size-1.5 dshx:shrink-0 dshx:rounded-full dshx:bg-muted-foreground"
        style={color === undefined ? undefined : { backgroundColor: color }}
      />
      <span className="dshx:truncate">{props.label.name}</span>
    </span>
  )
}

const AGO = { minutes: 'm', hours: 'h', days: 'd', months: 'mo', years: 'y' } as const

/** `5m`, `3h`, `2d`; `now` under a minute. */
export const ago = (iso: string, now: number = Date.now()): string => {
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return ''
  const age = relativeTime(at, now)
  return age.unit === 'now' ? 'now' : `${String(age.n)}${AGO[age.unit]}`
}

/** `5m ago`, `just now`. */
export const agoLong = (iso: string, now: number = Date.now()): string => {
  const short = ago(iso, now)
  return short === 'now' ? 'just now' : short.length === 0 ? '' : `${short} ago`
}

export const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`
