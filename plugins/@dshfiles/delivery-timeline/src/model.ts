import { Schema } from 'effect'
import type { TimelineSnapshot } from './api.js'

export const pullsSchema = Schema.Array(
  Schema.Struct({
    number: Schema.Number,
    title: Schema.String,
    html_url: Schema.String,
    created_at: Schema.String,
    updated_at: Schema.String,
    draft: Schema.Boolean,
    head: Schema.Struct({ sha: Schema.String }),
  }),
)
export const runsSchema = Schema.Struct({
  total_count: Schema.Number,
  workflow_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      workflow_id: Schema.Number,
      run_attempt: Schema.Number,
      name: Schema.NullOr(Schema.String),
      html_url: Schema.String,
      head_sha: Schema.String,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      created_at: Schema.String,
      updated_at: Schema.String,
      run_started_at: Schema.NullOr(Schema.String),
      pull_requests: Schema.Array(Schema.Struct({ number: Schema.Number })),
    }),
  ),
})
export type Pulls = typeof pullsSchema.Type
export type Runs = typeof runsSchema.Type
export interface TimelineLink {
  readonly url: string
  readonly sessionId: string
}
export interface TimelineThread {
  readonly sessionId: string
  readonly title?: string | undefined
  readonly running: boolean
}

/** Only explicit links establish attribution. Missing/truncated activity never proves idleness. */
export const assembleTimeline = (input: {
  readonly repository: string
  readonly now: number
  readonly pulls: Pulls
  readonly runs: Runs
  readonly links: readonly TimelineLink[] | null
  readonly threads: readonly TimelineThread[] | null
  readonly warnings: readonly string[]
}): TimelineSnapshot => ({
  repository: input.repository,
  checkedAt: input.now,
  githubAt: input.now,
  linksAt: input.links === null ? null : input.now,
  activityAt: input.threads === null ? null : input.now,
  warnings: [...input.warnings],
  limited: input.pulls.length >= 30 || input.runs.total_count > input.runs.workflow_runs.length,
  rows: input.pulls.map(pr => {
    const checks = input.runs.workflow_runs
      .filter(run => run.head_sha === pr.head.sha || run.pull_requests.some(p => p.number === pr.number))
      .toSorted(
        (a, b) =>
          (a.id === b.id ? b.run_attempt - a.run_attempt : 0) ||
          Date.parse(b.updated_at) - Date.parse(a.updated_at) ||
          Date.parse(b.run_started_at ?? b.created_at) - Date.parse(a.run_started_at ?? a.created_at) ||
          Date.parse(b.created_at) - Date.parse(a.created_at) ||
          b.id - a.id,
      )
    const latest = new Map<number, Runs['workflow_runs'][number]>()
    for (const run of checks) if (run.head_sha === pr.head.sha && !latest.has(run.workflow_id)) latest.set(run.workflow_id, run)
    const failed = [...latest.values()].some(run => ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(run.conclusion ?? ''))
    const threads = [...new Set((input.links ?? []).filter(link => link.url.replace(/\/$/u, '') === pr.html_url).map(link => link.sessionId))].map(
      sessionId => {
        const found = input.threads?.find(thread => thread.sessionId === sessionId)
        return { sessionId, title: found?.title ?? sessionId, running: found?.running ?? null }
      },
    )
    // A complete successful activity read proves only that no explicitly linked DSH thread is running.
    const known = input.links !== null && input.threads !== null && threads.every(thread => thread.running !== null)
    const attention = !failed || pr.draft ? 'none' : !known ? 'activity-unknown' : threads.some(thread => thread.running) ? 'none' : 'unattended-failure'
    return {
      number: pr.number,
      title: pr.title,
      url: pr.html_url,
      sha: pr.head.sha,
      createdAt: pr.created_at,
      updatedAt: pr.updated_at,
      draft: pr.draft,
      attention,
      threads,
      checks: checks.map(run => ({
        id: run.id,
        attempt: run.run_attempt,
        name: run.name ?? 'GitHub Actions',
        url: run.html_url,
        sha: run.head_sha,
        status: run.status,
        conclusion: run.conclusion,
        startedAt: run.run_started_at ?? run.created_at,
        updatedAt: run.updated_at,
      })),
    }
  }),
})
