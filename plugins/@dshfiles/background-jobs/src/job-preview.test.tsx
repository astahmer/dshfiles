// @vitest-environment jsdom
import type { JobView } from '@deepseek-ai/dsh-jobs/view'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import type { ToolCallSectionProps } from '@dshfiles/tool-meta/tool-call-sections'
import { Profiler, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobsClient } from './job-preview-model.js'
import { JobPreviewDock, JobPreviewSection } from './job-preview.js'

const kill = vi.hoisted(() => vi.fn(async ({ jobId }: { readonly jobId: string }) => ({ jobId, outcome: 'requested' as const })))
vi.mock('@dshfiles/dshx/client', async original => ({
  ...(await original<typeof import('@dshfiles/dshx/client')>()),
  useApi: () => ({ kill }),
}))

afterEach(() => {
  cleanup()
  kill.mockClear()
})

const JOB_ID = 'bash-1a2b'
const SESSION = 'session-1'
const STARTED_AT = 1_000
type JobsSnapshot = ReturnType<JobsClient['state']['getSnapshot']>

// SAFETY: fixture rows carry only what the card reads; no registry validates the brands.
const row = (overrides: Partial<JobView> = {}): JobView =>
  ({
    id: JOB_ID,
    kind: 'bash',
    label: 'pnpm build',
    status: 'running',
    owner: SESSION,
    startedAt: STARTED_AT,
    output: { total: 0, earliest: 0 },
    ...overrides,
  }) as JobView

/** A class like the real ClientJobsModel, so a detached `subscribe` fails here too. */
class FakeJobsState {
  private readonly listeners = new Set<() => void>()
  constructor(private snapshot: JobsSnapshot) {}
  getSnapshot(): JobsSnapshot {
    return this.snapshot
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  publish(next: Partial<JobsSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next }
    for (const listener of this.listeners) listener()
  }
}

const fakeJobs = (rows: readonly JobView[] = [row()]) => {
  const state = new FakeJobsState({ rows: { [SESSION]: rows }, observed: {} })
  const observe = vi.fn(() => vi.fn())
  const watchRows = vi.fn(() => vi.fn())
  const jobs: JobsClient = { state, watchRows, observe }
  return { jobs, publish: (next: Partial<JobsSnapshot>) => state.publish(next), observe, watchRows }
}

// SAFETY: the card reads only these fields of the native owner.
const owner = (input: {
  readonly text?: string
  readonly expanded?: boolean
  readonly toggle?: () => void
  readonly toolName?: string
  readonly argsRaw?: string
}) =>
  ({
    phase: 'result',
    toolName: input.toolName ?? 'bash',
    block: {
      isError: false,
      content: [{ type: 'text', text: input.text ?? `started background job ${JOB_ID}` }],
      call: input.argsRaw === undefined ? null : { name: input.toolName ?? 'bash', argsRaw: input.argsRaw },
    },
    useDisclosure: () => ({ expanded: input.expanded ?? false, toggle: input.toggle ?? (() => undefined) }),
  }) as unknown as ToolCallSectionProps['owner']

const translate = ((key: string, params?: Record<string, string>) => (params === undefined ? key : `${key} ${Object.values(params).join(' ')}`)) as never

const bindings = {
  t: translate,
  useThreadLabel: () => (id: string) => `Thread ${id}`,
  openThread: vi.fn(),
  openProcesses: vi.fn(),
}

const renderCard = (input: Parameters<typeof owner>[0], jobs = fakeJobs()) => {
  render(
    <PluginQueryProvider>
      <JobPreviewSection {...bindings} jobs={jobs.jobs} owner={owner(input)} sessionId={SESSION} />
    </PluginQueryProvider>,
  )
  return jobs
}

const card = () => document.querySelector('[data-dshfiles-live-preview="job"]')

describe('JobPreviewSection', () => {
  it('renders nothing for a call that started no job, or a job the registry no longer holds', () => {
    renderCard({ toolName: 'read' })
    expect(card()).toBeNull()
    renderCard({}, fakeJobs([]))
    expect(card()).toBeNull()
  })

  it('renders nothing while the job runs (the dock shows it), and the finished card after', () => {
    const fake = renderCard({})
    expect(card()).toBeNull()
    act(() => fake.publish({ rows: { [SESSION]: [row({ status: 'completed', finishedAt: STARTED_AT + 125_000 })] } }))
    expect(card()?.getAttribute('data-state')).toBe('completed')
    expect(card()?.querySelector('[data-slot="status-glyph"]')?.getAttribute('data-status')).toBe('done')
    expect(screen.getByRole('status').textContent).toBe('statusCompleted')
    expect(screen.getByText('pnpm build')).toBeTruthy()
    // One clock in the kit's grammar, no visible status badge and no "Background job" label.
    expect(screen.getByText('2m 05s')).toBeTruthy()
    expect(card()?.querySelector('[data-slot="badge"]')).toBeNull()
    expect(screen.queryByText('previewKind')).toBeNull()
    expect(fake.observe).not.toHaveBeenCalled()
  })

  it('titles the job by the description its call carried, with the command as the second line', async () => {
    const fake = fakeJobs([row({ label: 'for i in 1 2 3; do echo compiled; done' })])
    render(
      <PluginQueryProvider>
        <JobPreviewSection
          {...bindings}
          jobs={fake.jobs}
          owner={owner({ argsRaw: JSON.stringify({ command: 'for i in 1 2 3; do echo compiled; done', description: 'Build', run_in_background: true }) })}
          sessionId={SESSION}
        />
        <JobPreviewDock {...bindings} jobs={fake.jobs} sessionId={SESSION} />
      </PluginQueryProvider>,
    )
    // C7/Q4: a running job is one card on screen, in the dock, titled by its description.
    await waitFor(() => expect(document.querySelectorAll('[data-job-title]')).toHaveLength(1))
    expect(document.querySelectorAll('[data-job-id]')).toHaveLength(1)
    expect(document.querySelector('[data-job-title]')?.textContent).toBe('Build')
    expect(document.querySelector('[data-job-command]')?.textContent).toBe('for i in 1 2 3; do echo compiled; done')
    expect(document.querySelector('[data-dshfiles-live-preview-seat="dock"]')?.getAttribute('aria-label')).toBe('previewKind: Build')
    expect(document.querySelector('[data-slot="status-glyph"]')?.getAttribute('data-status')).toBe('working')
  })

  it('streams output only while open and releases the stream on collapse', () => {
    const fake = fakeJobs([row({ status: 'completed', finishedAt: STARTED_AT + 5_000 })])
    const stopStream = vi.fn()
    fake.observe.mockReturnValue(stopStream)
    const Toggle = () => {
      const [expanded, setExpanded] = useState(true)
      return (
        <PluginQueryProvider>
          <JobPreviewSection {...bindings} jobs={fake.jobs} owner={owner({ expanded, toggle: () => setExpanded(false) })} sessionId={SESSION} />
        </PluginQueryProvider>
      )
    }
    render(<Toggle />)
    expect(fake.observe).toHaveBeenCalledWith(SESSION, JOB_ID)
    act(() => fake.publish({ observed: { [JOB_ID]: { text: 'compiling', gapBefore: false } } }))
    expect(screen.getByText('compiling')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /previewToggle/ }))
    expect(stopStream).toHaveBeenCalledOnce()
  })

  it('does not re-render the transcript above it per output chunk, and the collapsed card ignores roster offsets', () => {
    const fake = fakeJobs()
    const parentRender = vi.fn()
    let section = 0
    const Transcript = () => {
      parentRender()
      return (
        <Profiler id="section" onRender={() => (section += 1)}>
          <PluginQueryProvider>
            <JobPreviewSection {...bindings} jobs={fake.jobs} owner={owner({})} sessionId={SESSION} />
          </PluginQueryProvider>
        </Profiler>
      )
    }
    render(<Transcript />)
    const rendered = () => ({ parent: parentRender.mock.calls.length, section })
    const before = rendered()
    for (const total of [10, 20, 30]) act(() => fake.publish({ rows: { [SESSION]: [row({ output: { total, earliest: 0 } })] } }))
    expect(rendered()).toEqual(before)
    act(() => fake.publish({ rows: { [SESSION]: [row({ status: 'completed', finishedAt: STARTED_AT + 5_000 })] } }))
    expect(rendered()).toEqual({ parent: before.parent, section: before.section + 1 })
    expect(card()?.getAttribute('data-state')).toBe('completed')
  })

  it('stops a job only after an explicit confirmation, which can be backed out of', async () => {
    render(
      <PluginQueryProvider>
        <JobPreviewDock {...bindings} jobs={fakeJobs().jobs} sessionId={SESSION} />
      </PluginQueryProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /previewToggle/ }))
    fireEvent.click(screen.getByRole('button', { name: 'stop' }))
    expect(kill).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'stopCancel' }))
    expect(screen.queryByRole('button', { name: 'stopConfirm' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'stop' }))
    fireEvent.click(screen.getByRole('button', { name: 'stopConfirm' }))
    await waitFor(() => expect(kill).toHaveBeenCalledWith({ jobId: JOB_ID, confirm: true }))
  })

  it('offers no Stop on a settled job', () => {
    renderCard({ expanded: true }, fakeJobs([row({ status: 'failed', detail: 'exit code: 3', finishedAt: Date.now() })]))
    expect(screen.queryByRole('button', { name: 'stop' })).toBeNull()
    expect(screen.getByText('exit code: 3')).toBeTruthy()
  })

  it('links a job owned by another thread to that thread', () => {
    // SAFETY: the card treats the owner as an opaque id.
    renderCard(
      { expanded: true },
      fakeJobs([row({ owner: 'session-2' as NonNullable<JobView['owner']>, status: 'completed', finishedAt: STARTED_AT + 5_000 })]),
    )
    fireEvent.click(screen.getByRole('button', { name: /previewThread/ }))
    expect(bindings.openThread).toHaveBeenCalledWith('session-2')
    expect(screen.queryByText('previewThisThread')).toBeNull()
  })

  it('names the current thread as owner without a link to itself', () => {
    renderCard({ expanded: true }, fakeJobs([row({ status: 'completed', finishedAt: STARTED_AT + 5_000 })]))
    expect(screen.getByText('previewThisThread')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /previewThread/ })).toBeNull()
  })
})

describe('JobPreviewDock', () => {
  const renderDock = (jobs = fakeJobs()) => {
    render(
      <PluginQueryProvider>
        <JobPreviewDock {...bindings} jobs={jobs.jobs} sessionId={SESSION} />
      </PluginQueryProvider>,
    )
    return jobs
  }
  const dockCards = () => document.querySelectorAll('[data-dshfiles-live-preview-seat="dock"]')

  it('lists running jobs only, and clears as they settle', () => {
    // SAFETY: the dock treats the job id as an opaque key.
    const fake = renderDock(fakeJobs([row(), row({ id: 'bash-2c3d' as JobView['id'], status: 'completed', finishedAt: STARTED_AT + 1 })]))
    expect(dockCards()).toHaveLength(1)
    act(() => fake.publish({ rows: { [SESSION]: [row({ status: 'completed', finishedAt: STARTED_AT + 1 })] } }))
    expect(dockCards()).toHaveLength(0)
    expect(document.querySelector('[data-dshfiles-live-preview-dock]')).toBeNull()
  })

  it('leads an untitled row with its state word, the command after it in mono, and ends with Open in Processes (council round 8 C3)', () => {
    // SAFETY: the dock treats the job id as an opaque key; a fresh id has no title from an earlier card.
    renderDock(fakeJobs([row({ id: 'bash-9e8f' as JobView['id'] })]))
    const dock = dockCards()[0]
    expect(dock?.querySelector('[data-slot="composer-row-label"]')?.textContent).toBe('previewStateRunning')
    const command = dock?.querySelector('[data-job-command]')
    expect(command?.textContent).toBe('pnpm build')
    expect(command?.className).toContain('dshx:font-mono!')
    // The state word is the label, so no second status line is read out.
    expect(dock?.querySelector('[role="status"]')).toBeNull()
    const link = dock?.querySelector('[data-slot="composer-row-actions"] [data-job-open-processes]')
    expect(link?.textContent).toBe('previewOpenProcesses')
    if (!(link instanceof HTMLElement)) throw new Error('no Open in Processes')
    fireEvent.click(link)
    expect(bindings.openProcesses).toHaveBeenCalled()
  })

  it("ends in the dock's fixed action column, so its clock lines up with a subagent row's (council round 18, B1.2)", () => {
    // SAFETY: the dock treats the job id as an opaque key; a fresh id has no title from an earlier card.
    renderDock(fakeJobs([row({ id: 'bash-col' as JobView['id'] })]))
    const link = dockCards()[0]?.querySelector('[data-job-open-processes]')
    if (!(link instanceof HTMLElement)) throw new Error('no Open in Processes')
    expect(link.hasAttribute('data-live-work-action')).toBe(true)
    expect(link.className).toContain('dshx:min-w-34')
    expect(link.className).toContain('dshx:justify-end')
    expect(link.className).toContain('dshx:@max-pane-narrow:min-w-0')
    expect(link.classList.contains('dshx:shrink')).toBe(false)
  })

  it('renders nothing for a thread with no running job', () => {
    renderDock(fakeJobs([]))
    expect(document.querySelector('[data-dshfiles-live-preview-dock]')).toBeNull()
  })

  it('expands a row by itself, streaming only that job', () => {
    const fake = renderDock()
    expect(fake.observe).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /previewToggle/ }))
    expect(fake.observe).toHaveBeenCalledWith(SESSION, JOB_ID)
  })

  it('does not re-render the dock for output frames', () => {
    const fake = fakeJobs()
    let commits = 0
    render(
      <Profiler id="dock" onRender={() => (commits += 1)}>
        <PluginQueryProvider>
          <JobPreviewDock {...bindings} jobs={fake.jobs} sessionId={SESSION} />
        </PluginQueryProvider>
      </Profiler>,
    )
    commits = 0
    for (const total of [10, 20, 30]) act(() => fake.publish({ rows: { [SESSION]: [row({ output: { total, earliest: 0 } })] } }))
    expect(commits).toBe(0)
  })

  it('fills the composer card width, like the subagents dock, instead of the whole chat column', () => {
    renderDock()
    const dock = document.querySelector('[data-dshfiles-live-preview-dock="jobs"]')
    expect(dock?.className).toContain('dshx:max-w-(--dsh-composer-card-max-width)')
    expect(dock?.className).toContain('dshx:w-[calc(100%-var(--dsh-composer-side-clearance,0px)*2)]')
    expect(dock?.className).not.toContain('dshx:w-full')
  })
})
