import { readFileSync } from 'node:fs'
import { DiffParse } from '@dshfiles/plugin-ui/diff-parse'
import { Option } from 'effect'
import { describe, expect, it } from 'vitest'
import { GitHubRead, type FileRaw } from '../src/github-read.js'
import { GhModel } from '../src/gh.js'

const text = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

describe('search answers', () => {
  it('reads every pull request row with its state, checks rollup and labels', () => {
    const answer = Option.getOrThrow(GitHubRead.search(text('search-cli.json'), 'involved'))
    expect(answer.viewer).toBe('octocat')
    expect(answer.items).toHaveLength(8)
    const row = answer.items.find(item => item.number === 15108)
    expect(row).toMatchObject({
      repo: 'cli/cli',
      url: 'https://github.com/cli/cli/pull/15108',
      state: 'OPEN',
      isDraft: false,
      checks: 'passing',
      reviewRequested: false,
    })
    expect(answer.items.find(item => item.number === 14927)?.checks).toBe('failing')
    expect(answer.items.find(item => item.number === 15192)?.checks).toBeNull()
  })

  it('marks the rows of the review search, and keeps the mark when the involvement search also returns them', () => {
    const involved = Option.getOrThrow(GitHubRead.search(text('search-cli.json'), 'involved')).items
    const review = Option.getOrThrow(GitHubRead.search(text('search-cli.json'), 'review-requested')).items.slice(0, 2)
    const merged = GitHubRead.mergeSearches([involved, review])
    expect(merged).toHaveLength(8)
    expect(merged.filter(item => item.reviewRequested).map(item => item.number)).toEqual(review.map(item => item.number))
  })

  it('reads nothing from an error page instead of throwing', () => {
    expect(Option.isNone(GitHubRead.search('<html>502 Bad Gateway</html>', 'involved'))).toBe(true)
  })
})

describe('stats answers', () => {
  it('reads sizes and mergeability in request order', () => {
    const stats = GitHubRead.stats(text('stats-cli.json'))
    expect(stats.map(row => row.url)).toEqual(['https://github.com/cli/cli/pull/9000', 'https://github.com/cli/cli/pull/15108'])
    expect(stats[0]).toMatchObject({ additions: expect.any(Number), deletions: expect.any(Number), changedFiles: 4 })
  })

  it('builds one aliased query with the owner and name quoted', () => {
    expect(GitHubRead.statsQuery([{ owner: 'cli', name: 'cli', number: 7 }])).toBe(
      'query{p0:repository(owner:"cli",name:"cli"){pullRequest(number:7){url additions deletions changedFiles mergeable}}}',
    )
  })
})

describe('detail answers', () => {
  it('reads a merged pull request: who merged it, and a timeline oldest first that opens, commits and merges', () => {
    const detail = GitHubRead.detail(text('detail-cli-9000.json'), 1)
    if (detail === null || detail === undefined) throw new Error('the fixture did not decode')
    expect(detail.state).toBe('MERGED')
    expect(detail.mergedBy?.login).toBeTruthy()
    expect(detail.commits).toHaveLength(detail.commitsTotal)
    expect(detail.timeline[0]).toMatchObject({ kind: 'event', event: 'opened' })
    expect(detail.timeline.some(item => item.kind === 'event' && item.event === 'merged')).toBe(true)
    expect(detail.timeline.filter(item => item.kind === 'commit')).toHaveLength(detail.commits.length)
    expect(detail.timelineOmitted).toBe(0)
    const opened = Date.parse(detail.createdAt)
    const times = detail.timeline.map(item => Math.max(opened, Date.parse(item.kind === 'commit' ? item.commit.committedAt : item.at)))
    expect(times).toEqual([...times].sort((left, right) => left - right))
  })

  it('reads an open pull request: reviewers with verdicts, checks and the rollup, the viewer not requested', () => {
    const detail = GitHubRead.detail(text('detail-cli-15108.json'), 1)
    if (detail === null || detail === undefined) throw new Error('the fixture did not decode')
    expect(detail.state).toBe('OPEN')
    expect(detail.viewer).toBe('octocat')
    expect(detail.reviewRequested).toBe(false)
    expect(detail.reviewers.find(reviewer => reviewer.login === 'tidy-dev')).toMatchObject({ state: 'APPROVED', requested: false, stale: false, kind: 'user' })
    expect(detail.checks).toBe('passing')
    expect(detail.checkList.length).toBe(detail.checksTotal)
    expect(detail.checkList.every(check => check.status === 'success' || check.status === 'skipped' || check.status === 'neutral')).toBe(true)
    expect(detail.timeline.some(item => item.kind === 'review')).toBe(true)
  })

  it('answers null for a pull request GitHub does not have, and undefined for an unreadable answer', () => {
    expect(GitHubRead.detail('{"data":{"viewer":{"login":"octocat"},"repository":{"pullRequest":null}}}', 1)).toBeNull()
    expect(GitHubRead.detail('not json', 1)).toBeUndefined()
  })
})

describe('reviewers', () => {
  it('leaves out the author, keeps a team request, fades a verdict on an older commit and notes a re-request', () => {
    const reviewers = GitHubRead.reviewersOf({
      author: 'alice',
      headRefOid: 'head',
      requests: [
        { __typename: 'Team', combinedSlug: 'acme/core' },
        { __typename: 'User', login: 'bob', avatarUrl: null },
      ],
      reviews: [
        { author: { login: 'alice' }, state: 'COMMENTED', commit: { oid: 'head' } },
        { author: { login: 'bob' }, state: 'CHANGES_REQUESTED', commit: { oid: 'older' } },
        { author: { login: 'carol' }, state: 'APPROVED', commit: { oid: 'head' } },
      ],
    })
    expect(reviewers).toEqual([
      { login: 'bob', avatarUrl: null, kind: 'user', state: 'CHANGES_REQUESTED', requested: true, stale: true },
      { login: 'carol', avatarUrl: null, kind: 'user', state: 'APPROVED', requested: false, stale: false },
      { login: 'acme/core', avatarUrl: null, kind: 'team', state: null, requested: true, stale: false },
    ])
  })
})

describe('check statuses', () => {
  it('maps check runs and status contexts onto the seven statuses', () => {
    expect(GitHubRead.checkStatusOf({ status: 'IN_PROGRESS', conclusion: null })).toBe('pending')
    expect(GitHubRead.checkStatusOf({ status: 'WAITING', conclusion: null })).toBe('action-required')
    expect(GitHubRead.checkStatusOf({ status: 'COMPLETED', conclusion: 'TIMED_OUT' })).toBe('failure')
    expect(GitHubRead.checkStatusOf({ status: 'COMPLETED', conclusion: 'CANCELLED' })).toBe('cancelled')
    expect(GitHubRead.checkStatusOf({ status: 'COMPLETED', conclusion: 'SKIPPED' })).toBe('skipped')
    expect(GitHubRead.checkStatusOf({ state: 'ERROR' })).toBe('failure')
    expect(GitHubRead.checkStatusOf({ state: 'EXPECTED' })).toBe('pending')
    expect(GitHubRead.rollupOf('ERROR')).toBe('failing')
    expect(GitHubRead.rollupOf(null)).toBeNull()
  })
})

describe('changed files as one diff', () => {
  const file = (patch: Partial<FileRaw>): FileRaw => ({ filename: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, ...patch })

  it('rebuilds git headers the diff view parses: added, removed, renamed and binary files', () => {
    const patch = [
      GitHubRead.patchOf(file({ status: 'added', filename: 'src/new.ts', patch: '@@ -0,0 +1 @@\n+export const a = 1', deletions: 0 })),
      GitHubRead.patchOf(file({ status: 'removed', filename: 'src/old.ts', patch: '@@ -1 +0,0 @@\n-export const b = 2', additions: 0 })),
      GitHubRead.patchOf(file({ status: 'renamed', filename: 'src/c2.ts', previous_filename: 'src/c.ts', patch: '@@ -1 +1 @@\n-x\n+y' })),
      GitHubRead.patchOf(file({ filename: 'logo.png' })),
    ].join('')
    expect(patch).toContain('diff --git a/src/c.ts b/src/c2.ts\nrename from src/c.ts\nrename to src/c2.ts')
    expect(patch).toContain('--- /dev/null\n+++ b/src/new.ts')
    expect(patch).toContain('Binary files a/logo.png and b/logo.png differ')
    const parsed = DiffParse.patchFiles(patch).flatMap(entry => entry.files)
    expect(parsed.map(entry => entry.name)).toEqual(['src/new.ts', 'src/old.ts', 'src/c2.ts', 'logo.png'])
  })

  it('parses the captured files page of cli/cli#9000 into its four files', () => {
    const rows = GitHubRead.filesPage(text('files-cli-9000.json'))
    if (rows === undefined) throw new Error('the fixture did not decode')
    const parsed = DiffParse.patchFiles(rows.map(GitHubRead.patchOf).join('')).flatMap(entry => entry.files)
    expect(parsed.map(entry => entry.name)).toEqual(rows.map(row => row.filename))
  })
})

describe('gh failures', () => {
  it('names the recovery from the exit code and stderr, and redacts tokens', () => {
    expect(GhModel.classify(4, 'To get started with GitHub CLI, please run:  gh auth login')).toBe('signed-out')
    expect(GhModel.classify(1, 'gh: HTTP 502: Bad Gateway')).toBe('unavailable')
    expect(GhModel.classify(1, 'API rate limit exceeded for user')).toBe('rate-limited')
    expect(GhModel.classify(1, 'GraphQL: Could not resolve to a PullRequest with the number of 1. (repository.pullRequest)')).toBe('not-found')
    expect(GhModel.classify(1, 'something else')).toBe('failed')
    expect(GhModel.summarize('first\nleaked ghp_abcdefghijklmnopqrstuvwxyz0123 here\n')).toBe('first leaked <redacted> here')
  })
})
