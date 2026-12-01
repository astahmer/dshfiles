// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TooltipProvider } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { PluginQueryProvider, QueryClient } from '@dshfiles/plugin-ui/query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Option } from 'effect'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { GitHubRead } from '../src/github-read.js'
import type { CheckoutTargetsOutput, InboxOutput, PullRequestDetail, StartThreadInput } from '../src/model.js'
import { PullRequestsPage } from '../src/page.js'
import { ViewerServicesContext, type ThreadLink, type ViewerServices } from '../src/services.js'
import { PullRequestDetailPanel } from '../src/detail.js'
import { ThreadPullRequestView } from '../src/thread-view.js'

// jsdom gives `import.meta.url` no file path: vitest runs from the plugin folder.
const text = (name: string): string => readFileSync(join(process.cwd(), 'tests', 'fixtures', name), 'utf8')
const detailOf = (name: string): PullRequestDetail => {
  const detail = GitHubRead.detail(text(name), 1)
  if (detail === null || detail === undefined) throw new Error(`${name} did not decode`)
  return detail
}
const OPEN_PR = detailOf('detail-cli-15108.json')
const SESSION = 'session-1'

const fakeServices = (overrides: Partial<ViewerServices> = {}, initialLinks: readonly ThreadLink[] = []) => {
  let links = [...initialLinks]
  const link = vi.fn(
    async (input: { readonly sessionId: string; readonly url: string } | { readonly sessionId: string; readonly number: number; readonly cwd: string }) => {
      const url = 'url' in input ? input.url : `https://github.com/cli/cli/pull/${String(input.number)}`
      const created: ThreadLink = { sessionId: input.sessionId, url, repo: 'cli/cli', number: Number(url.split('/').at(-1)), watching: false, state: 'OPEN' }
      links = [...links, created]
      return created
    },
  )
  const unlink = vi.fn(async (input: { readonly sessionId: string; readonly url: string }) => {
    links = links.filter(entry => entry.url !== input.url)
  })
  const startThread = vi.fn(async (input: StartThreadInput) => ({
    sessionId: 'session-new',
    workspaceId: `${input.projectId}-ws`,
    path: '/repo-threads/thread-abc123',
    vcs: 'jj',
    base: `${OPEN_PR.headRefName}@origin`,
    linked: true,
    instructed: true,
  }))
  const services: ViewerServices = {
    inbox: async () => {
      const answer = Option.getOrThrow(GitHubRead.search(text('search-cli.json'), 'involved'))
      const items = answer.items.map((item, index) =>
        index === 0 ? { ...item, author: { login: 'octocat', avatarUrl: null } } : index === 1 ? { ...item, reviewRequested: true } : item,
      )
      return { viewer: 'octocat', items, truncated: false, fetchedAt: 1, failures: [] } satisfies InboxOutput
    },
    stats: async () => ({ stats: [], failed: [] }),
    detail: async () => OPEN_PR,
    files: async () => ({ files: [], patch: '', truncated: false, fetchedAt: 1 }),
    branch: async () => ({
      vcs: 'jj',
      branch: 'expiring-tokens',
      pullRequest: { url: OPEN_PR.url, number: OPEN_PR.number, title: OPEN_PR.title, state: 'OPEN', isDraft: false },
      note: null,
    }),
    links: { forThread: async () => links, all: async () => links, link, unlink },
    checkoutTargets: async (): Promise<CheckoutTargetsOutput> => ({
      url: OPEN_PR.url,
      repo: OPEN_PR.repo,
      number: OPEN_PR.number,
      headRefName: OPEN_PR.headRefName,
      headRepo: null,
      state: 'OPEN',
      targets: [
        { projectId: 'cli', title: 'cli', path: '/repo', vcs: 'jj', remote: 'origin', base: `${OPEN_PR.headRefName}@origin`, available: true, reason: null },
        {
          projectId: 'cli-plain',
          title: 'cli (plain git)',
          path: '/plain',
          vcs: 'none',
          remote: 'origin',
          base: null,
          available: false,
          reason: 'No plugin creates workspaces for /plain.',
        },
      ],
      note: null,
    }),
    startThread,
    threads: () => [{ sessionId: SESSION, title: 'Token work', cwd: '/repo' }],
    thread: sessionId => (sessionId === SESSION ? { sessionId, title: 'Token work', cwd: '/repo' } : undefined),
    openThread: vi.fn(),
    openThreadView: vi.fn(() => true),
    openPage: vi.fn(),
    ...overrides,
  }
  return { services, link, unlink, startThread }
}

/** A fresh query cache per render: the plugin's shared client (a singleton) would carry one test's links into the next. */
const renderWith = (services: ViewerServices, node: ReactNode) =>
  render(
    <PluginQueryProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ViewerServicesContext.Provider value={services}>
        <TooltipProvider>{node}</TooltipProvider>
      </ViewerServicesContext.Provider>
    </PluginQueryProvider>,
  )

beforeAll(() => {
  // Radix positions its menus with ResizeObserver and scrolls the focused item into view; jsdom has neither.
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  HTMLElement.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

describe('a thread’s Pull request view', () => {
  it('offers the branch’s open pull request, links it, then shows it in the same detail as the page', async () => {
    const { services, link } = fakeServices()
    renderWith(services, <ThreadPullRequestView sessionId={SESSION} />)
    expect(await screen.findByText('No pull request linked to this thread')).toBeTruthy()
    expect(await screen.findByText('Open pull request for expiring-tokens')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Link #15108 to this thread' }))
    await waitFor(() => expect(link).toHaveBeenCalledWith({ sessionId: SESSION, url: OPEN_PR.url }))
    expect(await screen.findByRole('heading', { name: OPEN_PR.title })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Summary' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Timeline' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Code' })).toBeTruthy()
  })

  it('links by number in the thread’s repository, and unlinks back to the empty view', async () => {
    const { services, link, unlink } = fakeServices({ branch: async () => ({ vcs: 'git', branch: null, pullRequest: null, note: 'No branch here.' }) })
    renderWith(services, <ThreadPullRequestView sessionId={SESSION} />)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Pull request URL or number' }), { target: { value: '#15108' } })
    fireEvent.click(screen.getByRole('button', { name: /^Link$/u }))
    await waitFor(() => expect(link).toHaveBeenCalledWith({ sessionId: SESSION, number: 15108, cwd: '/repo' }))
    fireEvent.click(await screen.findByRole('button', { name: /Unlink/u }))
    await waitFor(() => expect(unlink).toHaveBeenCalledWith({ sessionId: SESSION, url: 'https://github.com/cli/cli/pull/15108' }))
    expect(await screen.findByText('No pull request linked to this thread')).toBeTruthy()
  })

  it('refuses text that is neither a pull request URL nor a number, and says what it takes', async () => {
    const { services, link } = fakeServices()
    renderWith(services, <ThreadPullRequestView sessionId={SESSION} />)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Pull request URL or number' }), { target: { value: 'the auth one' } })
    fireEvent.click(screen.getByRole('button', { name: /^Link$/u }))
    expect((await screen.findByRole('alert')).textContent).toContain('Paste a github.com pull request URL')
    expect(link).not.toHaveBeenCalled()
  })
})

describe('the Pull requests page', () => {
  it('groups Authored, Review requested and Others, opens one beside the list, and closes it with Escape', async () => {
    const { services } = fakeServices()
    renderWith(services, <PullRequestsPage refreshMinutes={0} />)
    const authored = await screen.findByRole('region', { name: 'Authored' })
    expect(within(authored).getAllByRole('listitem')).toHaveLength(1)
    expect(within(screen.getByRole('region', { name: 'Review requested' })).getAllByRole('listitem')).toHaveLength(1)
    expect(within(screen.getByRole('region', { name: 'Others' })).getAllByRole('listitem')).toHaveLength(6)
    const row = screen.getByText(OPEN_PR.title).closest('button')
    if (row === null) throw new Error('the row is not a button')
    fireEvent.click(row)
    expect(await screen.findByRole('heading', { name: OPEN_PR.title, level: 2 })).toBeTruthy()
    expect(row.getAttribute('aria-current')).toBe('true')
    fireEvent.keyDown(row, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('heading', { name: OPEN_PR.title, level: 2 })).toBeNull())
  })

  it('shows how to sign in when gh is signed out', async () => {
    const { services } = fakeServices({
      inbox: async () => ({
        viewer: null,
        items: [],
        truncated: false,
        fetchedAt: 1,
        failures: [],
        unavailable: {
          reason: 'signed-out',
          message: 'GitHub CLI could not search pull requests. Run `gh auth login` in a terminal on the DSH machine, then refresh.',
        },
      }),
    })
    renderWith(services, <PullRequestsPage refreshMinutes={0} />)
    expect(await screen.findByText(/gh auth login/u)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })
})

describe('Start thread', () => {
  it('lists the projects that hold the branch, starts a thread in a new workspace of one, and opens it', async () => {
    const { services, startThread } = fakeServices()
    renderWith(services, <PullRequestDetailPanel url={OPEN_PR.url} context={{ kind: 'page', onClose: () => {} }} />)
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Start thread' }), { key: 'Enter' })
    const item = await screen.findByRole('menuitem', { name: /New jj workspace from bagtoad\/expiring-login-tokens@origin/u })
    expect(screen.getByText('No plugin creates workspaces for /plain.')).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /cli \(plain git\)/u })).toBeNull()
    fireEvent.click(item)
    await waitFor(() => expect(startThread).toHaveBeenCalledWith({ url: OPEN_PR.url, projectId: 'cli' }))
    await waitFor(() => expect(services.openThread).toHaveBeenCalledWith('session-new'))
    expect((await screen.findByRole('status')).textContent).toContain('Started a thread in a new jj workspace')
  })

  it('says why the thread did not start, with what to do, and can be dismissed', async () => {
    const { services } = fakeServices({
      startThread: async () => {
        throw new Error('Could not create a workspace from bagtoad/expiring-login-tokens@origin: no such bookmark. Check that the branch still exists.')
      },
    })
    renderWith(services, <PullRequestDetailPanel url={OPEN_PR.url} context={{ kind: 'page', onClose: () => {} }} />)
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Start thread' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /New jj workspace/u }))
    expect((await screen.findByRole('alert')).textContent).toContain('Check that the branch still exists')
    expect(services.openThread).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })
})
