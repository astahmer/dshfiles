import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'
import { AutoLink, type AutoLinkPorts } from '../src/auto-link.js'
import { BranchModel } from '../src/branch.js'
import { PullRequestList } from '../src/list-logic.js'
import { PullRequestUrl, type PullRequestStats, type PullRequestSummary } from '../src/model.js'
import { InboxQuery } from '../src/search-query.js'
import { ViewLogic } from '../src/view-logic.js'

const { defaultLink, githubMarkdown, parseLinkReference, timelineEntries } = ViewLogic

const row = (number: number, patch: Partial<PullRequestSummary> = {}): PullRequestSummary => ({
  url: `https://github.com/acme/app/pull/${String(number)}`,
  repo: 'acme/app',
  number,
  title: `PR ${String(number)}`,
  state: 'OPEN',
  isDraft: false,
  isPrivate: false,
  author: { login: 'someone', avatarUrl: null },
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: `2026-11-${String(10 + number).padStart(2, '0')}T00:00:00Z`,
  headRefName: `feature-${String(number)}`,
  baseRefName: 'main',
  reviewDecision: null,
  checks: null,
  labels: [],
  reviewRequested: false,
  ...patch,
})

describe('search strings', () => {
  it('runs the involvement and review searches for everything involving you, open by default', () => {
    expect(InboxQuery.searches({})).toEqual([
      { role: 'involved', query: 'involves:@me is:pr archived:false is:open sort:updated-desc' },
      { role: 'review-requested', query: 'review-requested:@me is:pr archived:false is:open sort:updated-desc' },
    ])
  })

  it('scopes to one search per involvement, a state, a repository and the user’s qualifiers', () => {
    expect(InboxQuery.searches({ involvement: 'authored', state: 'merged', repo: 'acme/app', query: 'label:bug author:me "two words"' })).toEqual([
      { role: 'authored', query: 'author:@me is:pr archived:false is:merged repo:acme/app label:bug author:@me "two words" sort:updated-desc' },
    ])
    expect(InboxQuery.searches({ involvement: 'reviewing', state: 'closed' })[0]?.query).toBe(
      'review-requested:@me is:pr archived:false is:closed is:unmerged sort:updated-desc',
    )
  })

  it('drops pasted qualifiers the filters own, so they cannot contradict them', () => {
    expect(InboxQuery.userTerms('is:open repo:other/repo sort:created-asc -is:draft fix review:approved')).toBe('fix review:approved')
  })
})

describe('grouping and order', () => {
  it('groups Authored, Review requested, then Others, dropping empty groups', () => {
    const groups = PullRequestList.groups({
      items: [row(1), row(2, { author: { login: 'me', avatarUrl: null } }), row(3, { reviewRequested: true })],
      viewer: 'me',
      involvement: 'all',
      sort: 'updated',
      stats: new Map(),
    })
    expect(groups.map(group => [group.label, group.items.map(item => item.number)])).toEqual([
      ['Authored', [2]],
      ['Review requested', [3]],
      ['Others', [1]],
    ])
  })

  it('shows one unlabelled group for a single involvement', () => {
    const groups = PullRequestList.groups({ items: [row(1), row(2)], viewer: 'me', involvement: 'reviewing', sort: 'updated', stats: new Map() })
    expect(groups.map(group => [group.label, group.items.map(item => item.number)])).toEqual([['', [2, 1]]])
  })

  it('orders by merge readiness: approved and passing, passing, other, closed, then conflicting; smaller first on a tie', () => {
    const stats = (url: string, size: number, mergeable: PullRequestStats['mergeable'] = 'MERGEABLE'): [string, PullRequestStats] => [
      url,
      { url, additions: size, deletions: 0, changedFiles: 1, mergeable },
    ]
    const items = [
      row(1, { checks: 'passing' }),
      row(2, { checks: 'passing', reviewDecision: 'APPROVED' }),
      row(3, { state: 'CLOSED' }),
      row(4, { checks: 'failing' }),
      row(5, { checks: 'passing' }),
      row(6, { checks: 'passing', reviewDecision: 'APPROVED' }),
    ]
    const sizes = new Map([stats(items[0]!.url, 50), stats(items[4]!.url, 5), stats(items[5]!.url, 1, 'CONFLICTING')])
    expect(PullRequestList.sort(items, 'ready', sizes).map(item => item.number)).toEqual([2, 5, 1, 4, 3, 6])
  })
})

describe('pull request references', () => {
  it('reads URLs with a tab or query, and bare or hashed numbers', () => {
    expect(PullRequestUrl.parse('https://github.com/cli/cli/pull/9000/files?w=1')).toEqual({ owner: 'cli', name: 'cli', repo: 'cli/cli', number: 9000 })
    expect(PullRequestUrl.parse('https://gitlab.com/a/b/-/merge_requests/1')).toBeUndefined()
    expect(parseLinkReference(' https://github.com/cli/cli/pull/9000/ ')).toEqual({ url: 'https://github.com/cli/cli/pull/9000' })
    expect(parseLinkReference('#42')).toEqual({ number: 42 })
    expect(parseLinkReference('42')).toEqual({ number: 42 })
    expect(parseLinkReference('#0')).toBeUndefined()
    expect(parseLinkReference('fix the bug')).toBeUndefined()
  })
})

describe('the timeline', () => {
  it('lists newest first and folds consecutive commits into one entry', () => {
    const commit = (oid: string, at: string) => ({
      kind: 'commit' as const,
      commit: { oid, shortOid: oid, headline: oid, author: null, authorName: null, committedAt: at, additions: 0, deletions: 0, checks: null },
    })
    const entries = timelineEntries([
      { kind: 'event', event: 'opened', actor: null, at: '2026-11-01T00:00:00Z', subject: null },
      commit('a', '2026-11-01T01:00:00Z'),
      commit('b', '2026-11-01T02:00:00Z'),
      { kind: 'comment', id: 'c', author: null, body: 'hi', bodyTruncated: false, at: '2026-11-02T00:00:00Z', url: '' },
    ])
    expect(entries.map(entry => (entry.kind === 'commits' ? entry.commits.map(item => item.oid).join('+') : entry.item.kind))).toEqual([
      'comment',
      'b+a',
      'event',
    ])
  })
})

describe('GitHub markdown', () => {
  it('hides template comments, turns a details summary into a bold line, and leaves code fences alone', () => {
    const body = [
      '<!-- Thank you for contributing! -->',
      '## Description',
      'Fix it.<br>Really.',
      '<details><summary><strong>What changed</strong></summary>',
      '',
      'More',
      '</details>',
      '```html',
      '<!-- kept --><details>x</details>',
      '```',
      '<!-- unterminated',
    ].join('\n')
    expect(githubMarkdown(body)).toBe(
      ['## Description', 'Fix it.', 'Really.', '', '**What changed**', '', 'More', '', '```html', '<!-- kept --><details>x</details>', '```'].join('\n'),
    )
    expect(githubMarkdown('<!-- only a template -->')).toBe('')
  })
})

describe('the thread view', () => {
  it('opens on the first open linked pull request', () => {
    const link = (number: number, state: 'OPEN' | 'MERGED' | null) => ({
      sessionId: 's',
      url: `u${String(number)}`,
      repo: 'a/b',
      number,
      watching: false,
      state,
    })
    expect(defaultLink([link(1, 'MERGED'), link(2, 'OPEN')])?.number).toBe(2)
    expect(defaultLink([link(1, 'MERGED'), link(2, null)])?.number).toBe(1)
    expect(defaultLink([])).toBeUndefined()
  })
})

describe('branch pull requests', () => {
  it('takes the first bookmark that is not a trunk name', () => {
    expect(BranchModel.headOf('main\nfeature/login*\n')).toBe('feature/login')
    expect(BranchModel.headOf('\n')).toBeNull()
    expect(BranchModel.note('jj', null)).toContain('No bookmark sits above trunk')
  })
})

describe('auto-link', () => {
  const ports = (input: { readonly url: string | null; readonly linked: readonly string[]; readonly remembered: readonly string[] }) => {
    const calls: string[] = []
    const value: AutoLinkPorts = {
      enabled: Effect.succeed(true),
      branchPullRequest: () => Effect.succeed(input.url),
      linked: () => Effect.succeed(input.linked),
      link: link => Effect.sync(() => void calls.push(`link ${link.sessionId} ${link.url} ${link.cwd}`)),
      remembered: () => Effect.succeed(input.remembered),
      remember: (sessionId, urls) => Effect.sync(() => void calls.push(`remember ${sessionId} ${urls.join(',')}`)),
    }
    return { value, calls }
  }
  const turn = { sessionId: 'session-1', cwd: '/repo' }

  it('links the branch pull request and remembers it', async () => {
    const { value, calls } = ports({ url: 'u1', linked: [], remembered: ['u0'] })
    expect(await Effect.runPromise(AutoLink.check(value, turn))).toBe('link')
    expect(calls).toEqual(['link session-1 u1 /repo', 'remember session-1 u0,u1'])
  })

  it('never links again a pull request it linked and someone unlinked', async () => {
    const { value, calls } = ports({ url: 'u1', linked: [], remembered: ['u1'] })
    expect(await Effect.runPromise(AutoLink.check(value, turn))).toBe('dismissed')
    expect(calls).toEqual([])
  })

  it('leaves a thread alone that links it already, or whose branch has none', async () => {
    expect(await Effect.runPromise(AutoLink.check(ports({ url: 'u1', linked: ['u1'], remembered: [] }).value, turn))).toBe('already-linked')
    expect(await Effect.runPromise(AutoLink.check(ports({ url: null, linked: [], remembered: [] }).value, turn))).toBe('none')
  })

  it('reads a completed top-level turn with a folder, and ignores subagents, folderless threads and shutdown', () => {
    const ended = { type: 'turn/end', data: { reason: { kind: 'completed' } } }
    expect(AutoLink.turnEndOf({ sessionId: 's', header: { cwd: '/repo' }, event: ended })).toEqual({ sessionId: 's', cwd: '/repo' })
    expect(AutoLink.turnEndOf({ sessionId: 's', header: { cwd: '/repo', parentSession: 'p' }, event: ended })).toBeNull()
    expect(AutoLink.turnEndOf({ sessionId: 's', header: {}, event: ended })).toBeNull()
    expect(
      AutoLink.turnEndOf({
        sessionId: 's',
        header: { cwd: '/repo' },
        event: { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'disposed' } } } },
      }),
    ).toBeNull()
  })
})
