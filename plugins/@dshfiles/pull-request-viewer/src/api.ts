import { defineApi, method } from '@dshfiles/dshx/api'
import {
  branchInputSchema,
  branchOutputSchema,
  checkoutTargetsInputSchema,
  checkoutTargetsOutputSchema,
  startThreadInputSchema,
  startThreadOutputSchema,
  type CheckoutTargetsOutput,
  type StartThreadOutput,
  detailInputSchema,
  filesInputSchema,
  filesOutputSchema,
  inboxInputSchema,
  inboxOutputSchema,
  pullRequestDetailSchema,
  statsInputSchema,
  statsOutputSchema,
  type BranchOutput,
  type FilesOutput,
  type InboxOutput,
  type PullRequestDetail,
} from './model.js'

/** The patch text an agent reads at most from one `pull_request_files` call; the page reads the whole diff. */
const TOOL_PATCH_CHARS = 60_000

const renderInbox = (output: InboxOutput): string => {
  if (output.unavailable !== undefined) return `Pull requests unavailable: ${output.unavailable.message}`
  const rows = output.items.map(item => {
    const state = item.isDraft ? 'draft' : item.state.toLowerCase()
    const role = item.author?.login === output.viewer ? 'authored' : item.reviewRequested ? 'review requested' : 'involved'
    const checks = item.checks === null ? '' : ` · checks ${item.checks}`
    return `${item.repo}#${String(item.number)} ${item.title} (${state}, ${role}${checks}) ${item.url}`
  })
  const notes = [
    ...output.failures.map(failure => `Partial: ${failure}`),
    output.truncated ? 'More pull requests match; narrow the query or raise the limit.' : '',
  ].filter(note => note.length > 0)
  return [...(rows.length === 0 ? ['No pull requests match.'] : rows), ...notes].join('\n')
}

const renderDetail = (detail: PullRequestDetail): string => {
  const state = detail.isDraft ? 'draft' : detail.state.toLowerCase()
  const reviewers = detail.reviewers.map(reviewer => `${reviewer.login}: ${reviewer.state?.toLowerCase() ?? 'requested'}${reviewer.stale ? ' (stale)' : ''}`)
  const failing = detail.checkList.filter(check => check.status === 'failure').map(check => check.name)
  const conversation = detail.timeline
    .filter(item => item.kind === 'comment' || item.kind === 'review')
    .slice(-10)
    .map(item => {
      if (item.kind === 'comment') return `- ${item.author?.login ?? 'ghost'} commented ${item.at}: ${item.body.slice(0, 400)}`
      if (item.kind === 'review')
        return `- ${item.author?.login ?? 'ghost'} ${item.state.toLowerCase()} ${item.at}${item.body.length > 0 ? `: ${item.body.slice(0, 400)}` : ''}`
      return ''
    })
  return [
    `${detail.repo}#${String(detail.number)} ${detail.title}`,
    `${state} · ${detail.author?.login ?? 'ghost'} wants to merge ${detail.headRefName} into ${detail.baseRefName} · ${String(detail.changedFiles)} files +${String(detail.additions)} −${String(detail.deletions)} · mergeable ${detail.mergeable.toLowerCase()}`,
    `Review: ${detail.reviewDecision?.toLowerCase() ?? 'none'}${reviewers.length > 0 ? ` (${reviewers.join(', ')})` : ''} · unresolved threads ${String(detail.unresolvedThreads)}`,
    `Checks: ${detail.checks ?? 'none'} (${String(detail.checksTotal)})${failing.length > 0 ? ` · failing: ${failing.join(', ')}` : ''}`,
    `Commits: ${String(detail.commitsTotal)} · ${detail.url}`,
    '',
    detail.body.length > 0 ? detail.body : '(no description)',
    ...(conversation.length > 0 ? ['', 'Latest conversation:', ...conversation] : []),
  ].join('\n')
}

const renderFiles = (output: FilesOutput): string => {
  const list = output.files.map(
    file => `${file.status} ${file.previousPath === null ? '' : `${file.previousPath} → `}${file.path} +${String(file.additions)} −${String(file.deletions)}`,
  )
  const patch =
    output.patch.length > TOOL_PATCH_CHARS ? `${output.patch.slice(0, TOOL_PATCH_CHARS)}\n… (diff cut at ${String(TOOL_PATCH_CHARS)} characters)` : output.patch
  return [...list, output.truncated ? 'More files changed than the viewer reads; open the pull request on GitHub for the rest.' : '', '', patch].join('\n')
}

const renderBranch = (output: BranchOutput): string =>
  output.pullRequest === null
    ? (output.note ?? 'No open pull request for this folder.')
    : `${output.branch ?? '?'} → #${String(output.pullRequest.number)} ${output.pullRequest.title} ${output.pullRequest.url}`

const renderTargets = (output: CheckoutTargetsOutput): string =>
  [
    `${output.repo}#${String(output.number)} branch ${output.headRefName}${output.headRepo === null ? '' : ` (fork ${output.headRepo})`}:`,
    ...output.targets.map(target =>
      target.available
        ? `- ${target.title} (${target.projectId}) · ${target.vcs} · new workspace from ${target.base ?? '?'} · ${target.path}`
        : `- ${target.title} (${target.projectId}) · unavailable: ${target.reason ?? 'unknown'}`,
    ),
    output.note ?? '',
  ]
    .filter(line => line.length > 0)
    .join('\n')

const renderStart = (output: StartThreadOutput): string =>
  [
    `Started thread ${output.sessionId} in a new ${output.vcs === 'jj' ? 'jj workspace' : output.vcs === 'git' ? 'git worktree' : 'workspace'} from ${output.base}${output.path === null ? '' : ` at ${output.path}`}.`,
    output.linked
      ? 'The pull request is linked to it.'
      : 'The pull request is not linked (the pull-requests plugin is not loaded): link it with pull_request_link.',
    output.instructed ? 'Its prompt says which pull request it works on and how to push to it.' : '',
  ]
    .filter(line => line.length > 0)
    .join(' ')

export const pullRequestViewerApi = defineApi({
  id: 'pull-request-viewer',
  version: 1,
  owner: '@dshfiles/pull-request-viewer',
  methods: {
    inbox: method({
      input: inboxInputSchema,
      output: inboxOutputSchema,
      description:
        'List the GitHub pull requests involving the signed-in gh account (authored, review requested, assigned, mentioned or commented), newest update first, with state, checks and review decision. Filter by state (open by default), involvement, repository (owner/name) and GitHub search qualifiers in query. Read-only.',
      tool: { name: 'pull_request_inbox', readOnly: true, render: renderInbox },
    }),
    stats: method({
      input: statsInputSchema,
      output: statsOutputSchema,
      description: 'Read additions, deletions, changed files and mergeability of up to fifty pull requests by URL, in one batched GitHub read. Read-only.',
    }),
    detail: method({
      input: detailInputSchema,
      output: pullRequestDetailSchema,
      description:
        'Read one GitHub pull request by URL: description, branches, size, mergeability, reviewers and their verdicts, labels, checks, commits, and its comments, reviews and lifecycle events. Read-only.',
      tool: { name: 'pull_request_view', readOnly: true, render: renderDetail },
    }),
    files: method({
      input: filesInputSchema,
      output: filesOutputSchema,
      description: 'Read the changed files of one GitHub pull request by URL, with each file’s status and line counts and a unified diff. Read-only.',
      tool: { name: 'pull_request_files', readOnly: true, render: renderFiles },
    }),
    branch: method({
      input: branchInputSchema,
      output: branchOutputSchema,
      description:
        'Find the open GitHub pull request of a folder’s current jj bookmark or git branch (the calling thread’s folder when cwd is omitted). Read-only; link it with pull_request_link.',
      tool: { name: 'pull_request_for_branch', readOnly: true, render: renderBranch },
    }),
    checkoutTargets: method({
      input: checkoutTargetsInputSchema,
      output: checkoutTargetsOutputSchema,
      description:
        'The registered projects that can start a thread on a GitHub pull request’s branch: each project with a remote for the branch’s repository, its version-control system, the base its new workspace would start from, or why it cannot. Read-only.',
      tool: { name: 'pull_request_checkout_targets', readOnly: true, render: renderTargets },
    }),
    startThread: method({
      input: startThreadInputSchema,
      output: startThreadOutputSchema,
      description:
        'Start a new thread on a GitHub pull request’s branch, in a new jj workspace or git worktree of one project pull_request_checkout_targets lists: fetches the branch, creates the workspace from it, starts the thread without a prompt, links the pull request to it and tells its agent how to push. Creates a workspace and a thread; nothing is pushed. Call only when the user asked for this.',
      tool: { name: 'pull_request_start_thread', render: renderStart },
    }),
  },
})
