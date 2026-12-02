/**
 * What the viewer asks GitHub and how it reads the answers: the GraphQL documents and the pure decoders from GitHub's
 * shapes to the wire model in `model.ts`. No process runs here, so every decoder is tested on captured answers.
 *
 * Sizes (`additions`, `deletions`, `changedFiles`) and `mergeable` stay out of the list query: with them two searches of
 * fifty rows timed out at GitHub (502 after 10 s), without them they answer in about 2 s; `stats` reads them for the
 * rows on screen in one aliased query (30 rows: 1.5 s, 1 point). Measured 2026-12-01.
 */
import { Option, Schema } from 'effect'
import {
  MAX_BODY_CHARS,
  type Actor,
  type ChangedFile,
  type Check,
  type CheckStatus,
  type ChecksRollup,
  type Commit,
  type PullRequestDetail,
  type PullRequestStats,
  type PullRequestSummary,
  type Reviewer,
  type ReviewState,
  type TimelineItem,
  timelineItemTime,
} from './model.js'
import type { SearchRole } from './search-query.js'

const ACTOR = 'login avatarUrl'
const LIST_FIELDS = `number title url state isDraft createdAt updatedAt reviewDecision headRefName baseRefName author{${ACTOR}} repository{nameWithOwner isPrivate} labels(first:10){nodes{name color}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}`

const TIMELINE_TYPES = [
  'ISSUE_COMMENT',
  'PULL_REQUEST_REVIEW',
  'MERGED_EVENT',
  'CLOSED_EVENT',
  'REOPENED_EVENT',
  'READY_FOR_REVIEW_EVENT',
  'CONVERT_TO_DRAFT_EVENT',
  'HEAD_REF_FORCE_PUSHED_EVENT',
  'REVIEW_REQUESTED_EVENT',
].join(',')

const DETAIL_QUERY = `query($owner:String!,$name:String!,$number:Int!){viewer{login}
repository(owner:$owner,name:$name){pullRequest(number:$number){
${LIST_FIELDS} body mergedAt closedAt mergedBy{${ACTOR}} headRefOid isCrossRepository headRepository{nameWithOwner}
additions deletions changedFiles mergeable mergeStateStatus
assignees(first:10){nodes{${ACTOR}}}
reviewRequests(first:20){nodes{requestedReviewer{__typename ...on User{${ACTOR}} ...on Team{combinedSlug avatarUrl}}}}
latestReviews(first:30){nodes{author{${ACTOR}} state commit{oid}}}
reviewThreads(first:100){totalCount nodes{isResolved}}
allCommits:commits(last:100){totalCount nodes{commit{oid abbreviatedOid messageHeadline committedDate additions deletions author{name user{${ACTOR}}} statusCheckRollup{state}}}}
timelineItems(last:100,itemTypes:[${TIMELINE_TYPES}]){filteredCount nodes{__typename
...on IssueComment{id author{${ACTOR}} body createdAt url}
...on PullRequestReview{id author{${ACTOR}} state body submittedAt createdAt url comments{totalCount}}
...on MergedEvent{actor{${ACTOR}} createdAt}
...on ClosedEvent{actor{${ACTOR}} createdAt}
...on ReopenedEvent{actor{${ACTOR}} createdAt}
...on ReadyForReviewEvent{actor{${ACTOR}} createdAt}
...on ConvertToDraftEvent{actor{${ACTOR}} createdAt}
...on HeadRefForcePushedEvent{actor{${ACTOR}} createdAt}
...on ReviewRequestedEvent{actor{${ACTOR}} createdAt requestedReviewer{__typename ...on User{login} ...on Team{combinedSlug}}}
}}
head:commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:100){totalCount nodes{__typename
...on CheckRun{name status conclusion detailsUrl startedAt completedAt isRequired(pullRequestNumber:$number) checkSuite{workflowRun{workflow{name}}}}
...on StatusContext{context state targetUrl description createdAt isRequired(pullRequestNumber:$number)}
}}}}}}
}}}`

// Decoders: GitHub's shapes, read leniently (optional where GitHub may omit a field) and checked once.
const actorRaw = Schema.NullOr(Schema.Struct({ login: Schema.String, avatarUrl: Schema.optional(Schema.NullOr(Schema.String)) }))
const rollupRaw = Schema.NullOr(Schema.Struct({ state: Schema.String }))
const listNodeRaw = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  url: Schema.String,
  state: Schema.Literals(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  reviewDecision: Schema.NullOr(Schema.Literals(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'])),
  headRefName: Schema.String,
  baseRefName: Schema.String,
  author: actorRaw,
  repository: Schema.Struct({ nameWithOwner: Schema.String, isPrivate: Schema.Boolean }),
  labels: Schema.NullOr(Schema.Struct({ nodes: Schema.Array(Schema.NullOr(Schema.Struct({ name: Schema.String, color: Schema.String }))) })),
  commits: Schema.Struct({ nodes: Schema.Array(Schema.NullOr(Schema.Struct({ commit: Schema.Struct({ statusCheckRollup: rollupRaw }) }))) }),
})
type ListNodeRaw = typeof listNodeRaw.Type

const searchRaw = Schema.Struct({
  data: Schema.Struct({
    viewer: Schema.Struct({ login: Schema.String }),
    search: Schema.Struct({ issueCount: Schema.Number, nodes: Schema.Array(Schema.Unknown) }),
  }),
})

const statsNodeRaw = Schema.Struct({
  url: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFiles: Schema.Number,
  mergeable: Schema.Literals(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
})
const statsAliasRaw = Schema.NullOr(Schema.Struct({ pullRequest: Schema.NullOr(statsNodeRaw) }))
const statsRaw = Schema.Struct({ data: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)) })

const commitRaw = Schema.Struct({
  oid: Schema.String,
  abbreviatedOid: Schema.String,
  messageHeadline: Schema.String,
  committedDate: Schema.String,
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
  author: Schema.NullOr(Schema.Struct({ name: Schema.NullOr(Schema.String), user: actorRaw })),
  statusCheckRollup: rollupRaw,
})
const checkRunRaw = Schema.Struct({
  __typename: Schema.Literal('CheckRun'),
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  detailsUrl: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  completedAt: Schema.NullOr(Schema.String),
  isRequired: Schema.optional(Schema.Boolean),
  checkSuite: Schema.optional(
    Schema.NullOr(Schema.Struct({ workflowRun: Schema.NullOr(Schema.Struct({ workflow: Schema.NullOr(Schema.Struct({ name: Schema.String })) })) })),
  ),
})
const statusContextRaw = Schema.Struct({
  __typename: Schema.Literal('StatusContext'),
  context: Schema.String,
  state: Schema.String,
  targetUrl: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  createdAt: Schema.NullOr(Schema.String),
  isRequired: Schema.optional(Schema.Boolean),
})
/** A rollup context: a check run, a commit status, or a kind this viewer does not show (left out). */
const checkNodeRaw = Schema.Union([checkRunRaw, statusContextRaw, Schema.Struct({ __typename: Schema.String })])
type CheckNodeRaw = typeof checkNodeRaw.Type

const reviewerRaw = Schema.NullOr(
  Schema.Struct({
    __typename: Schema.String,
    login: Schema.optional(Schema.String),
    combinedSlug: Schema.optional(Schema.String),
    avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
  }),
)
const timelineRaw = Schema.Struct({
  __typename: Schema.String,
  id: Schema.optional(Schema.String),
  author: Schema.optional(actorRaw),
  actor: Schema.optional(actorRaw),
  body: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  createdAt: Schema.optional(Schema.NullOr(Schema.String)),
  submittedAt: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.optional(Schema.String),
  comments: Schema.optional(Schema.Struct({ totalCount: Schema.Number })),
  requestedReviewer: Schema.optional(reviewerRaw),
})
const detailRaw = Schema.Struct({
  data: Schema.Struct({
    viewer: Schema.Struct({ login: Schema.String }),
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            ...listNodeRaw.fields,
            body: Schema.String,
            mergedAt: Schema.NullOr(Schema.String),
            closedAt: Schema.NullOr(Schema.String),
            mergedBy: actorRaw,
            headRefOid: Schema.String,
            isCrossRepository: Schema.Boolean,
            headRepository: Schema.NullOr(Schema.Struct({ nameWithOwner: Schema.String })),
            additions: Schema.Number,
            deletions: Schema.Number,
            changedFiles: Schema.Number,
            mergeable: Schema.Literals(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
            mergeStateStatus: Schema.String,
            assignees: Schema.Struct({ nodes: Schema.Array(actorRaw) }),
            reviewRequests: Schema.NullOr(Schema.Struct({ nodes: Schema.Array(Schema.NullOr(Schema.Struct({ requestedReviewer: reviewerRaw }))) })),
            latestReviews: Schema.NullOr(
              Schema.Struct({
                nodes: Schema.Array(
                  Schema.NullOr(Schema.Struct({ author: actorRaw, state: Schema.String, commit: Schema.NullOr(Schema.Struct({ oid: Schema.String })) })),
                ),
              }),
            ),
            reviewThreads: Schema.Struct({ totalCount: Schema.Number, nodes: Schema.Array(Schema.NullOr(Schema.Struct({ isResolved: Schema.Boolean }))) }),
            allCommits: Schema.Struct({ totalCount: Schema.Number, nodes: Schema.Array(Schema.NullOr(Schema.Struct({ commit: commitRaw }))) }),
            // `totalCount` counts every item type; `filteredCount` counts the ones `itemTypes` asked for.
            timelineItems: Schema.Struct({ filteredCount: Schema.Number, nodes: Schema.Array(Schema.NullOr(timelineRaw)) }),
            head: Schema.Struct({
              nodes: Schema.Array(
                Schema.NullOr(
                  Schema.Struct({
                    commit: Schema.Struct({
                      statusCheckRollup: Schema.NullOr(
                        Schema.Struct({
                          state: Schema.String,
                          contexts: Schema.Struct({ totalCount: Schema.Number, nodes: Schema.Array(checkNodeRaw) }),
                        }),
                      ),
                    }),
                  }),
                ),
              ),
            }),
          }),
        ),
      }),
    ),
  }),
})

const fileRaw = Schema.Struct({
  filename: Schema.String,
  previous_filename: Schema.optional(Schema.String),
  status: Schema.Literals(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged']),
  additions: Schema.Number,
  deletions: Schema.Number,
  patch: Schema.optional(Schema.String),
})
const filesPageRaw = Schema.Array(fileRaw)
export type FileRaw = typeof fileRaw.Type

const decodeListNode = Schema.decodeUnknownOption(listNodeRaw)
const decodeSearch = Schema.decodeUnknownOption(Schema.fromJsonString(searchRaw))
const decodeStats = Schema.decodeUnknownOption(Schema.fromJsonString(statsRaw))
const decodeDetail = Schema.decodeUnknownOption(Schema.fromJsonString(detailRaw))
const decodeFilesPage = Schema.decodeUnknownOption(Schema.fromJsonString(filesPageRaw))
const decodeStatsAlias = Schema.decodeUnknownOption(statsAliasRaw)

const actorOf = (raw: typeof actorRaw.Type): Actor | null => (raw === null ? null : { login: raw.login, avatarUrl: raw.avatarUrl ?? null })

const bounded = (text: string): { readonly body: string; readonly bodyTruncated: boolean } =>
  text.length > MAX_BODY_CHARS ? { body: text.slice(0, MAX_BODY_CHARS), bodyTruncated: true } : { body: text, bodyTruncated: false }

const REVIEW_STATES: ReadonlySet<string> = new Set<ReviewState>(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'])
const isReviewState = (state: string | undefined): state is ReviewState => state !== undefined && REVIEW_STATES.has(state)
const reviewStateOf = (state: string | undefined): ReviewState | undefined => (isReviewState(state) ? state : undefined)

const timeOf = (iso: string): number => {
  const parsed = Date.parse(iso)
  return Number.isNaN(parsed) ? 0 : parsed
}

export class GitHubRead {
  static readonly detailQuery = DETAIL_QUERY

  /** A search of pull requests with the list fields; `first` is at most 100. */
  static searchQuery(): string {
    return `query($q:String!,$first:Int!){viewer{login} search(query:$q,type:ISSUE,first:$first){issueCount nodes{__typename ...on PullRequest{${LIST_FIELDS}}}}}`
  }

  /** One aliased query reading the sizes and mergeability of up to fifty pull requests; owner and name are checked. */
  static statsQuery(targets: readonly { readonly owner: string; readonly name: string; readonly number: number }[]): string {
    return `query{${targets
      .map(
        (target, index) =>
          `p${String(index)}:repository(owner:${JSON.stringify(target.owner)},name:${JSON.stringify(target.name)}){pullRequest(number:${String(target.number)}){url additions deletions changedFiles mergeable}}`,
      )
      .join('')}}`
  }

  /** GitHub's rollup states (`SUCCESS`, `FAILURE`, `ERROR`, `PENDING`, `EXPECTED`) as the list shows them. */
  static rollupOf(state: string | null | undefined): ChecksRollup {
    switch (state) {
      case 'SUCCESS':
        return 'passing'
      case 'FAILURE':
      case 'ERROR':
        return 'failing'
      case 'PENDING':
      case 'EXPECTED':
        return 'pending'
      default:
        return null
    }
  }

  static summaryOf(node: ListNodeRaw, reviewRequested: boolean): PullRequestSummary {
    return {
      url: node.url,
      repo: node.repository.nameWithOwner,
      number: node.number,
      title: node.title,
      state: node.state,
      isDraft: node.isDraft,
      isPrivate: node.repository.isPrivate,
      author: actorOf(node.author),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
      headRefName: node.headRefName,
      baseRefName: node.baseRefName,
      reviewDecision: node.reviewDecision,
      checks: GitHubRead.rollupOf(node.commits.nodes.at(-1)?.commit.statusCheckRollup?.state),
      labels: (node.labels?.nodes ?? []).flatMap(label => (label === null ? [] : [label])),
      reviewRequested,
    }
  }

  /** One search answer: the viewer, its rows (pull requests only) and how many GitHub matched. */
  static search(
    text: string,
    role: SearchRole,
  ): Option.Option<{ readonly viewer: string; readonly items: readonly PullRequestSummary[]; readonly total: number }> {
    return decodeSearch(text).pipe(
      Option.map(answer => ({
        viewer: answer.data.viewer.login,
        total: answer.data.search.issueCount,
        items: answer.data.search.nodes.flatMap(node =>
          Option.match(decodeListNode(node), { onNone: () => [], onSome: decoded => [GitHubRead.summaryOf(decoded, role === 'review-requested')] }),
        ),
      })),
    )
  }

  /**
   * Merge the searches' rows by URL, newest update first. A row the review search returned keeps `reviewRequested`
   * even when the involvement search returned it too.
   */
  static mergeSearches(results: readonly (readonly PullRequestSummary[])[]): readonly PullRequestSummary[] {
    const byUrl = new Map<string, PullRequestSummary>()
    for (const rows of results)
      for (const row of rows) {
        const known = byUrl.get(row.url)
        byUrl.set(row.url, known === undefined ? row : { ...row, reviewRequested: known.reviewRequested || row.reviewRequested })
      }
    return [...byUrl.values()].sort((left, right) => timeOf(right.updatedAt) - timeOf(left.updatedAt))
  }

  /** The stats aliases of one answer, in request order; an alias GitHub could not answer is left out. */
  static stats(text: string): readonly PullRequestStats[] {
    return decodeStats(text).pipe(
      Option.match({
        onNone: () => [],
        onSome: answer =>
          Object.entries(answer.data ?? {})
            .sort(([left], [right]) => Number(left.slice(1)) - Number(right.slice(1)))
            .flatMap(([, alias]) =>
              Option.match(decodeStatsAlias(alias), {
                onNone: () => [],
                onSome: decoded => (decoded?.pullRequest === null || decoded?.pullRequest === undefined ? [] : [decoded.pullRequest]),
              }),
            ),
      }),
    )
  }

  /** A check run's or status context's state as one of the viewer's check statuses. */
  static checkStatusOf(input: { readonly status?: string; readonly conclusion?: string | null; readonly state?: string }): CheckStatus {
    if (input.state !== undefined) {
      if (input.state === 'SUCCESS') return 'success'
      if (input.state === 'FAILURE' || input.state === 'ERROR') return 'failure'
      return 'pending'
    }
    if (input.status === 'WAITING') return 'action-required'
    if (input.status !== 'COMPLETED') return 'pending'
    switch (input.conclusion) {
      case 'SUCCESS':
        return 'success'
      case 'FAILURE':
      case 'TIMED_OUT':
      case 'STARTUP_FAILURE':
        return 'failure'
      case 'CANCELLED':
        return 'cancelled'
      case 'SKIPPED':
        return 'skipped'
      case 'ACTION_REQUIRED':
        return 'action-required'
      default:
        return 'neutral'
    }
  }

  static checkOf(node: CheckNodeRaw): Check | undefined {
    if ('name' in node)
      return {
        name: node.name,
        workflow: node.checkSuite?.workflowRun?.workflow?.name ?? null,
        status: GitHubRead.checkStatusOf(node),
        description: null,
        url: node.detailsUrl,
        required: node.isRequired ?? false,
        startedAt: node.startedAt,
        completedAt: node.completedAt,
      }
    if ('context' in node)
      return {
        name: node.context,
        workflow: null,
        status: GitHubRead.checkStatusOf({ state: node.state }),
        description: node.description,
        url: node.targetUrl,
        required: node.isRequired ?? false,
        startedAt: node.createdAt,
        completedAt: null,
      }
    return undefined
  }

  static commitOf(raw: typeof commitRaw.Type): Commit {
    return {
      oid: raw.oid,
      shortOid: raw.abbreviatedOid,
      headline: raw.messageHeadline,
      author: actorOf(raw.author?.user ?? null),
      authorName: raw.author?.name ?? null,
      committedAt: raw.committedDate,
      additions: raw.additions ?? 0,
      deletions: raw.deletions ?? 0,
      checks: GitHubRead.rollupOf(raw.statusCheckRollup?.state),
    }
  }

  static timelineItemOf(raw: typeof timelineRaw.Type): TimelineItem | undefined {
    const at = raw.submittedAt ?? raw.createdAt ?? null
    if (at === null) return undefined
    const actor = actorOf(raw.actor ?? null)
    switch (raw.__typename) {
      case 'IssueComment':
        return { kind: 'comment', id: raw.id ?? at, author: actorOf(raw.author ?? null), ...bounded(raw.body ?? ''), at, url: raw.url ?? '' }
      case 'PullRequestReview': {
        const state = reviewStateOf(raw.state)
        // A pending review is the viewer's unsubmitted draft; it is not part of the conversation yet.
        if (state === undefined || state === 'PENDING') return undefined
        return {
          kind: 'review',
          id: raw.id ?? at,
          author: actorOf(raw.author ?? null),
          state,
          ...bounded(raw.body ?? ''),
          at,
          url: raw.url ?? '',
          comments: raw.comments?.totalCount ?? 0,
        }
      }
      case 'MergedEvent':
        return { kind: 'event', event: 'merged', actor, at, subject: null }
      case 'ClosedEvent':
        return { kind: 'event', event: 'closed', actor, at, subject: null }
      case 'ReopenedEvent':
        return { kind: 'event', event: 'reopened', actor, at, subject: null }
      case 'ReadyForReviewEvent':
        return { kind: 'event', event: 'ready', actor, at, subject: null }
      case 'ConvertToDraftEvent':
        return { kind: 'event', event: 'draft', actor, at, subject: null }
      case 'HeadRefForcePushedEvent':
        return { kind: 'event', event: 'force-pushed', actor, at, subject: null }
      case 'ReviewRequestedEvent':
        return { kind: 'event', event: 'review-requested', actor, at, subject: raw.requestedReviewer?.login ?? raw.requestedReviewer?.combinedSlug ?? null }
      default:
        return undefined
    }
  }

  /**
   * Requested reviewers and the latest verdict of everyone who reviewed, the author's own comments left out. A verdict
   * on an older head commit is stale, and the view fades it.
   */
  static reviewersOf(input: {
    readonly author: string | null
    readonly headRefOid: string
    readonly requests: readonly (typeof reviewerRaw.Type)[]
    readonly reviews: readonly { readonly author: typeof actorRaw.Type; readonly state: string; readonly commit: { readonly oid: string } | null }[]
  }): readonly Reviewer[] {
    const byLogin = new Map<string, Reviewer>()
    for (const review of input.reviews) {
      const state = reviewStateOf(review.state)
      if (review.author === null || state === undefined || state === 'PENDING' || review.author.login === input.author) continue
      byLogin.set(review.author.login, {
        login: review.author.login,
        avatarUrl: review.author.avatarUrl ?? null,
        kind: 'user',
        state,
        requested: false,
        stale: review.commit !== null && review.commit.oid !== input.headRefOid,
      })
    }
    for (const request of input.requests) {
      const login = request?.login ?? request?.combinedSlug
      if (request === null || login === undefined) continue
      const known = byLogin.get(login)
      byLogin.set(
        login,
        known === undefined
          ? { login, avatarUrl: request.avatarUrl ?? null, kind: request.__typename === 'Team' ? 'team' : 'user', state: null, requested: true, stale: false }
          : { ...known, requested: true },
      )
    }
    return [...byLogin.values()]
  }

  /** The detail answer, or undefined when it does not decode; `null` when GitHub has no such pull request. */
  static detail(text: string, fetchedAt: number): PullRequestDetail | null | undefined {
    const decoded = decodeDetail(text)
    if (Option.isNone(decoded)) return undefined
    const viewer = decoded.value.data.viewer.login
    const node = decoded.value.data.repository?.pullRequest
    if (node === null || node === undefined) return null
    const summary = GitHubRead.summaryOf(node, false)
    const commits = node.allCommits.nodes.flatMap(entry => (entry === null ? [] : [GitHubRead.commitOf(entry.commit)]))
    const rollup = node.head.nodes.at(-1)?.commit.statusCheckRollup ?? null
    const checkList = (rollup?.contexts.nodes ?? []).flatMap(check => GitHubRead.checkOf(check) ?? [])
    const reviewers = GitHubRead.reviewersOf({
      author: summary.author?.login ?? null,
      headRefOid: node.headRefOid,
      requests: (node.reviewRequests?.nodes ?? []).map(request => request?.requestedReviewer ?? null),
      reviews: (node.latestReviews?.nodes ?? []).flatMap(review => (review === null ? [] : [review])),
    })
    const events = node.timelineItems.nodes.flatMap(item => (item === null ? [] : (GitHubRead.timelineItemOf(item) ?? [])))
    const opened: TimelineItem = { kind: 'event', event: 'opened', actor: summary.author, at: node.createdAt, subject: null }
    // Commits made before the pull request opened show right after "opened", as GitHub's own timeline shows them.
    const openedAt = timeOf(node.createdAt)
    const sortTime = (item: TimelineItem): number => (item === opened ? openedAt : Math.max(openedAt, timeOf(timelineItemTime(item))))
    const timeline = [opened, ...events, ...commits.map((commit): TimelineItem => ({ kind: 'commit', commit }))]
      .map((item, index) => ({ item, index, time: sortTime(item) }))
      .sort((left, right) => left.time - right.time || left.index - right.index)
      .map(entry => entry.item)
    return {
      ...summary,
      checks: GitHubRead.rollupOf(rollup?.state),
      reviewRequested: reviewers.some(reviewer => reviewer.requested && reviewer.login === viewer),
      viewer,
      ...bounded(node.body),
      mergedAt: node.mergedAt,
      closedAt: node.closedAt,
      mergedBy: actorOf(node.mergedBy),
      headRefOid: node.headRefOid,
      headRepo: node.isCrossRepository ? (node.headRepository?.nameWithOwner ?? null) : null,
      additions: node.additions,
      deletions: node.deletions,
      changedFiles: node.changedFiles,
      mergeable: node.mergeable,
      mergeStateStatus: node.mergeStateStatus,
      assignees: node.assignees.nodes.flatMap(assignee => actorOf(assignee) ?? []),
      reviewers,
      reviewThreads: node.reviewThreads.totalCount,
      unresolvedThreads: node.reviewThreads.nodes.filter(thread => thread !== null && !thread.isResolved).length,
      checkList,
      checksTotal: rollup?.contexts.totalCount ?? 0,
      commits,
      commitsTotal: node.allCommits.totalCount,
      timeline,
      timelineOmitted: Math.max(0, node.timelineItems.filteredCount - node.timelineItems.nodes.length),
      fetchedAt,
    }
  }

  /** One REST page of changed files, or undefined when it does not decode. */
  static filesPage(text: string): readonly FileRaw[] | undefined {
    return Option.getOrUndefined(decodeFilesPage(text))
  }

  static changedFileOf(raw: FileRaw): ChangedFile {
    return {
      path: raw.filename,
      previousPath: raw.previous_filename ?? null,
      status: raw.status,
      additions: raw.additions,
      deletions: raw.deletions,
      hasPatch: raw.patch !== undefined,
    }
  }

  /**
   * One file as a `git diff` section, rebuilt from GitHub's per-file hunks so the diff view parses it like a local diff.
   * A file without hunks (binary, or withheld as too large) keeps its header and a `Binary files … differ` line.
   */
  static patchOf(raw: FileRaw): string {
    const before = raw.previous_filename ?? raw.filename
    const after = raw.filename
    const lines = [`diff --git a/${before} b/${after}`]
    if (raw.status === 'added') lines.push('new file mode 100644')
    if (raw.status === 'removed') lines.push('deleted file mode 100644')
    if (raw.status === 'renamed' && before !== after) lines.push(`rename from ${before}`, `rename to ${after}`)
    const from = raw.status === 'added' ? '/dev/null' : `a/${before}`
    const to = raw.status === 'removed' ? '/dev/null' : `b/${after}`
    if (raw.patch === undefined || raw.patch.length === 0) {
      if (raw.status !== 'renamed' || raw.additions + raw.deletions > 0) lines.push(`Binary files ${from} and ${to} differ`)
      return `${lines.join('\n')}\n`
    }
    lines.push(`--- ${from}`, `+++ ${to}`, raw.patch.endsWith('\n') ? raw.patch.slice(0, -1) : raw.patch)
    return `${lines.join('\n')}\n`
  }
}
