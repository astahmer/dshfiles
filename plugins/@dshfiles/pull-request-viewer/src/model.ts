/**
 * The wire shapes of the pull request viewer: what the Host reads from GitHub and hands to the page, the thread view and
 * the agent tools. Plain data, shared by both halves; the Host decodes GitHub's answers into these in `github-read.ts`.
 */
import { Schema } from 'effect'

const OWNER_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u
const PULL_REQUEST_URL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)$/u

/** A github.com pull request URL; enterprise hosts are not read. */
export const pullRequestUrlSchema = Schema.String.check(Schema.isPattern(PULL_REQUEST_URL))
export const repositorySchema = Schema.String.check(Schema.isPattern(OWNER_NAME))

const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
const timestamp = Schema.String

export const pullRequestStateSchema = Schema.Literals(['OPEN', 'CLOSED', 'MERGED'])
export type PullRequestState = typeof pullRequestStateSchema.Type

export const reviewDecisionSchema = Schema.NullOr(Schema.Literals(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']))
export type ReviewDecision = typeof reviewDecisionSchema.Type

/** The head commit's check rollup, reduced to one state: any failure fails, else pending, else passing. */
export const checksRollupSchema = Schema.NullOr(Schema.Literals(['passing', 'failing', 'pending']))
export type ChecksRollup = typeof checksRollupSchema.Type

export const mergeableSchema = Schema.Literals(['MERGEABLE', 'CONFLICTING', 'UNKNOWN'])
export type Mergeable = typeof mergeableSchema.Type

export const actorSchema = Schema.Struct({ login: Schema.String, avatarUrl: Schema.NullOr(Schema.String) })
export type Actor = typeof actorSchema.Type

export const labelSchema = Schema.Struct({ name: Schema.String, color: Schema.String })
export type Label = typeof labelSchema.Type

/** One row of the list: everything a search result carries cheaply (no sizes, no mergeability; see `stats`). */
export const pullRequestSummarySchema = Schema.Struct({
  url: pullRequestUrlSchema,
  repo: repositorySchema,
  number: count,
  title: Schema.String,
  state: pullRequestStateSchema,
  isDraft: Schema.Boolean,
  isPrivate: Schema.Boolean,
  author: Schema.NullOr(actorSchema),
  createdAt: timestamp,
  updatedAt: timestamp,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  reviewDecision: reviewDecisionSchema,
  checks: checksRollupSchema,
  labels: Schema.Array(labelSchema),
  /** Your review is requested (directly or through a team): the pull request came back from `review-requested:@me`. */
  reviewRequested: Schema.Boolean,
})
export type PullRequestSummary = typeof pullRequestSummarySchema.Type

export const inboxStateSchema = Schema.Literals(['open', 'closed', 'merged', 'all'])
export type InboxState = typeof inboxStateSchema.Type
export const involvementSchema = Schema.Literals(['all', 'reviewing', 'authored'])
export type Involvement = typeof involvementSchema.Type

export const INBOX_DEFAULT_LIMIT = 50
export const INBOX_MAX_LIMIT = 100
export const INBOX_MAX_QUERY = 200

export const inboxInputSchema = Schema.Struct({
  state: Schema.optional(inboxStateSchema),
  involvement: Schema.optional(involvementSchema),
  /** Only this repository (`owner/name`). */
  repo: Schema.optional(repositorySchema),
  /** Free text and GitHub qualifiers (`label:bug`, `author:octocat`, `review:approved`, `draft:true`). */
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(INBOX_MAX_QUERY))),
  limit: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: INBOX_MAX_LIMIT }))),
  /** Read GitHub now instead of answering from the last read of the same list (kept 30 seconds). */
  refresh: Schema.optional(Schema.Boolean),
})
export type InboxInput = typeof inboxInputSchema.Type

export const unavailableReasonSchema = Schema.Literals(['gh-missing', 'signed-out'])
export const unavailableSchema = Schema.Struct({ reason: unavailableReasonSchema, message: Schema.String })
export type Unavailable = typeof unavailableSchema.Type

export const inboxOutputSchema = Schema.Struct({
  /** The signed-in GitHub login; null when gh could not answer. */
  viewer: Schema.NullOr(Schema.String),
  items: Schema.Array(pullRequestSummarySchema),
  /** GitHub matched more than the list holds. */
  truncated: Schema.Boolean,
  fetchedAt: Schema.Number,
  /** gh is missing or signed out: nothing could be read, and `message` names the fix. */
  unavailable: Schema.optional(unavailableSchema),
  /** One of the searches failed while another answered; each entry is a message with its recovery. */
  failures: Schema.Array(Schema.String),
})
export type InboxOutput = typeof inboxOutputSchema.Type

export const STATS_MAX_URLS = 50

export const statsInputSchema = Schema.Struct({ urls: Schema.Array(pullRequestUrlSchema).check(Schema.isMaxLength(STATS_MAX_URLS)) })
export const pullRequestStatsSchema = Schema.Struct({
  url: pullRequestUrlSchema,
  additions: count,
  deletions: count,
  changedFiles: count,
  mergeable: mergeableSchema,
})
export type PullRequestStats = typeof pullRequestStatsSchema.Type
export const statsOutputSchema = Schema.Struct({ stats: Schema.Array(pullRequestStatsSchema), failed: Schema.Array(Schema.String) })
export type StatsOutput = typeof statsOutputSchema.Type

export const reviewStateSchema = Schema.Literals(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'])
export type ReviewState = typeof reviewStateSchema.Type

export const reviewerSchema = Schema.Struct({
  /** A user login, or `org/team` for a team review request. */
  login: Schema.String,
  avatarUrl: Schema.NullOr(Schema.String),
  kind: Schema.Literals(['user', 'team']),
  /** The reviewer's latest verdict; null while only requested. */
  state: Schema.NullOr(reviewStateSchema),
  /** Still asked to review. */
  requested: Schema.Boolean,
  /** The verdict predates the head commit. */
  stale: Schema.Boolean,
})
export type Reviewer = typeof reviewerSchema.Type

export const checkStatusSchema = Schema.Literals(['pending', 'action-required', 'success', 'failure', 'skipped', 'neutral', 'cancelled'])
export type CheckStatus = typeof checkStatusSchema.Type

export const checkSchema = Schema.Struct({
  name: Schema.String,
  workflow: Schema.NullOr(Schema.String),
  status: checkStatusSchema,
  description: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  required: Schema.Boolean,
  startedAt: Schema.NullOr(timestamp),
  completedAt: Schema.NullOr(timestamp),
})
export type Check = typeof checkSchema.Type

export const commitSchema = Schema.Struct({
  oid: Schema.String,
  shortOid: Schema.String,
  headline: Schema.String,
  author: Schema.NullOr(actorSchema),
  authorName: Schema.NullOr(Schema.String),
  committedAt: timestamp,
  additions: count,
  deletions: count,
  checks: checksRollupSchema,
})
export type Commit = typeof commitSchema.Type

export const MAX_BODY_CHARS = 20_000

const commentItemSchema = Schema.Struct({
  kind: Schema.Literal('comment'),
  id: Schema.String,
  author: Schema.NullOr(actorSchema),
  body: Schema.String,
  bodyTruncated: Schema.Boolean,
  at: timestamp,
  url: Schema.String,
})
const reviewItemSchema = Schema.Struct({
  kind: Schema.Literal('review'),
  id: Schema.String,
  author: Schema.NullOr(actorSchema),
  state: reviewStateSchema,
  body: Schema.String,
  bodyTruncated: Schema.Boolean,
  at: timestamp,
  url: Schema.String,
  /** Line comments the review carries. */
  comments: count,
})
export const timelineEventSchema = Schema.Literals(['opened', 'merged', 'closed', 'reopened', 'ready', 'draft', 'force-pushed', 'review-requested'])
export type TimelineEvent = typeof timelineEventSchema.Type
const eventItemSchema = Schema.Struct({
  kind: Schema.Literal('event'),
  event: timelineEventSchema,
  actor: Schema.NullOr(actorSchema),
  at: timestamp,
  /** What the event names: the requested reviewer. */
  subject: Schema.NullOr(Schema.String),
})
const commitItemSchema = Schema.Struct({ kind: Schema.Literal('commit'), commit: commitSchema })
export const timelineItemSchema = Schema.Union([commentItemSchema, reviewItemSchema, eventItemSchema, commitItemSchema])
export type TimelineItem = typeof timelineItemSchema.Type

/** When a timeline item happened: a commit's commit time, anything else its own. */
export const timelineItemTime = (item: TimelineItem): string => (item.kind === 'commit' ? item.commit.committedAt : item.at)

export const detailInputSchema = Schema.Struct({ url: pullRequestUrlSchema, refresh: Schema.optional(Schema.Boolean) })
export type DetailInput = typeof detailInputSchema.Type

export const pullRequestDetailSchema = Schema.Struct({
  ...pullRequestSummarySchema.fields,
  viewer: Schema.NullOr(Schema.String),
  body: Schema.String,
  bodyTruncated: Schema.Boolean,
  mergedAt: Schema.NullOr(timestamp),
  closedAt: Schema.NullOr(timestamp),
  mergedBy: Schema.NullOr(actorSchema),
  headRefOid: Schema.String,
  /** The head repository when it differs from the base (a fork). */
  headRepo: Schema.NullOr(Schema.String),
  additions: count,
  deletions: count,
  changedFiles: count,
  mergeable: mergeableSchema,
  mergeStateStatus: Schema.String,
  assignees: Schema.Array(actorSchema),
  reviewers: Schema.Array(reviewerSchema),
  reviewThreads: count,
  unresolvedThreads: count,
  checkList: Schema.Array(checkSchema),
  checksTotal: count,
  commits: Schema.Array(commitSchema),
  commitsTotal: count,
  /** Oldest first: comments, reviews, commits and lifecycle events, the newest hundred of each kind GitHub returns. */
  timeline: Schema.Array(timelineItemSchema),
  /** Comments, reviews and events GitHub holds beyond the ones returned. */
  timelineOmitted: count,
  fetchedAt: Schema.Number,
})
export type PullRequestDetail = typeof pullRequestDetailSchema.Type

export const fileStatusSchema = Schema.Literals(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'])
export type FileStatus = typeof fileStatusSchema.Type

export const changedFileSchema = Schema.Struct({
  path: Schema.String,
  previousPath: Schema.NullOr(Schema.String),
  status: fileStatusSchema,
  additions: count,
  deletions: count,
  /** False for a binary file or one GitHub withholds as too large; the patch carries only its header. */
  hasPatch: Schema.Boolean,
})
export type ChangedFile = typeof changedFileSchema.Type

export const MAX_FILES = 1_000
export const MAX_PATCH_BYTES = 4 * 1024 * 1024

export const filesInputSchema = Schema.Struct({ url: pullRequestUrlSchema, refresh: Schema.optional(Schema.Boolean) })
export const filesOutputSchema = Schema.Struct({
  files: Schema.Array(changedFileSchema),
  /** A unified diff of every file, assembled from GitHub's per-file patches. */
  patch: Schema.String,
  /** More files or bytes than the viewer reads; the rest is on GitHub. */
  truncated: Schema.Boolean,
  fetchedAt: Schema.Number,
})
export type FilesOutput = typeof filesOutputSchema.Type

export const branchInputSchema = Schema.Struct({
  /** The folder to look in; an agent's own thread folder when omitted. */
  cwd: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096))),
})
export const branchPullRequestSchema = Schema.Struct({
  url: pullRequestUrlSchema,
  number: count,
  title: Schema.String,
  state: pullRequestStateSchema,
  isDraft: Schema.Boolean,
})
export const branchOutputSchema = Schema.Struct({
  vcs: Schema.Literals(['jj', 'git', 'none']),
  /** The bookmark or branch the folder works on; null on a detached head or the default branch. */
  branch: Schema.NullOr(Schema.String),
  pullRequest: Schema.NullOr(branchPullRequestSchema),
  /** Why nothing was found, in a sentence with what to do. */
  note: Schema.NullOr(Schema.String),
})
export type BranchOutput = typeof branchOutputSchema.Type

/** One registered project that can (or cannot) start a thread on a pull request's branch. */
export const checkoutTargetSchema = Schema.Struct({
  projectId: Schema.String,
  title: Schema.String,
  path: Schema.String,
  /** The version-control system of the provider claiming the project (`jj`, `git`), or `none`. */
  vcs: Schema.String,
  /** The remote the branch is fetched from. */
  remote: Schema.NullOr(Schema.String),
  /** What the workspace starts from: `<branch>@<remote>` (jj) or `<remote>/<branch>` (git). */
  base: Schema.NullOr(Schema.String),
  available: Schema.Boolean,
  /** Why it cannot start, with what to do; null when it can. */
  reason: Schema.NullOr(Schema.String),
})
export type CheckoutTarget = typeof checkoutTargetSchema.Type

export const checkoutTargetsInputSchema = Schema.Struct({ url: pullRequestUrlSchema })
export const checkoutTargetsOutputSchema = Schema.Struct({
  url: pullRequestUrlSchema,
  repo: repositorySchema,
  number: count,
  headRefName: Schema.String,
  /** The fork the branch lives in; null when it is the base repository. */
  headRepo: Schema.NullOr(Schema.String),
  state: pullRequestStateSchema,
  targets: Schema.Array(checkoutTargetSchema),
  /** Why nothing is listed, or a caution (a merged pull request's branch may be gone); null otherwise. */
  note: Schema.NullOr(Schema.String),
})
export type CheckoutTargetsOutput = typeof checkoutTargetsOutputSchema.Type

export const startThreadInputSchema = Schema.Struct({
  url: pullRequestUrlSchema,
  /** A project `pull_request_checkout_targets` lists as available. */
  projectId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
})
export type StartThreadInput = typeof startThreadInputSchema.Type
export const startThreadOutputSchema = Schema.Struct({
  sessionId: Schema.String,
  workspaceId: Schema.String,
  /** The new workspace's folder; null when the registry could not name it. */
  path: Schema.NullOr(Schema.String),
  vcs: Schema.String,
  base: Schema.String,
  /** The pull request is linked to the thread (false without @dshfiles/pull-requests). */
  linked: Schema.Boolean,
  /** The thread's prompt names the pull request and how to push to it (false without the session controller's instructions). */
  instructed: Schema.Boolean,
})
export type StartThreadOutput = typeof startThreadOutputSchema.Type

export class PullRequestUrl {
  /** `owner/name` and number of a github.com pull request URL, or undefined. */
  static parse(url: string): { readonly owner: string; readonly name: string; readonly repo: string; readonly number: number } | undefined {
    const match = PULL_REQUEST_URL.exec(
      url
        .trim()
        .replace(/[?#].*$/u, '')
        .replace(/\/(?:files|commits|checks)?\/?$/u, ''),
    )
    if (match === null) return undefined
    const [, owner, name, number] = match
    if (owner === undefined || name === undefined || number === undefined) return undefined
    return { owner, name, repo: `${owner}/${name}`, number: Number(number) }
  }

  static of(repo: string, number: number): string {
    return `https://github.com/${repo}/pull/${String(number)}`
  }
}
