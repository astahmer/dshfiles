import { describe, expect, it } from 'vitest'
import { Schema } from 'effect'
import { repositorySchema, snapshotSchema } from '../src/api.js'
import { assembleTimeline, type Runs } from '../src/model.js'
const pr = {
  number: 1,
  title: 'Fix',
  html_url: 'https://github.com/acme/app/pull/1',
  created_at: '2026-11-01T10:00:00Z',
  updated_at: '2026-11-01T11:00:00Z',
  draft: false,
  head: { sha: 'new' },
}
const run = {
  id: 1,
  workflow_id: 1,
  run_attempt: 1,
  name: 'CI',
  html_url: 'https://github.com/acme/app/actions/runs/1',
  head_sha: 'new',
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-11-01T10:00:00Z',
  updated_at: '2026-11-01T11:00:00Z',
  run_started_at: null,
  pull_requests: [{ number: 1 }],
}
const make = (overrides: Partial<Parameters<typeof assembleTimeline>[0]> = {}) =>
  assembleTimeline({
    repository: 'acme/app',
    now: 1000,
    pulls: [pr],
    runs: { total_count: 1, workflow_runs: [run] },
    links: [],
    threads: [],
    warnings: [],
    ...overrides,
  })
describe('delivery timeline ownership and attention', () => {
  it('reports a failure with no linked DSH agent without claiming external agents are absent', () => {
    const result = make()
    expect(result.rows[0]?.attention).toBe('unattended-failure')
    expect(Schema.is(snapshotSchema)(result)).toBe(true)
  })
  it('uses explicit PR URLs, not branch names or PR numbers from another repository', () => {
    const result = make({ links: [{ url: 'https://github.com/other/app/pull/1', sessionId: 'busy' }], threads: [{ sessionId: 'busy', running: true }] })
    expect(result.rows[0]?.threads).toEqual([])
  })
  it('keeps a failing linked PR attended while its thread runs', () => {
    expect(make({ links: [{ url: pr.html_url, sessionId: 'busy' }], threads: [{ sessionId: 'busy', running: true }] }).rows[0]?.attention).toBe('none')
  })
  it('does not infer idle activity from an unavailable or truncated thread listing', () => {
    expect(make({ links: null }).rows[0]?.attention).toBe('activity-unknown')
    expect(make({ links: [{ url: pr.html_url, sessionId: 'not-listed' }] }).rows[0]?.attention).toBe('activity-unknown')
  })
  it('keeps failed older heads visible without marking a successful new head failed', () => {
    const runs: Runs = {
      total_count: 2,
      workflow_runs: [
        { ...run, id: 2, head_sha: 'old' },
        { ...run, id: 3, conclusion: 'success' },
      ],
    }
    expect(make({ runs }).rows[0]?.attention).toBe('none')
    expect(make({ runs }).rows[0]?.checks).toHaveLength(2)
  })
  it('uses only the newest run for each workflow on the current head', () => {
    expect(
      make({ runs: { total_count: 2, workflow_runs: [run, { ...run, id: 2, created_at: '2026-11-02T10:00:00Z', conclusion: 'success' }] } }).rows[0]?.attention,
    ).toBe('none')
  })
  it('keeps a failed rerun of an older run visible after a newer run succeeded on the same SHA', () => {
    const rerun = { ...run, run_attempt: 2, run_started_at: '2026-11-03T10:00:00Z', updated_at: '2026-11-03T11:00:00Z' }
    const newer = {
      ...run,
      id: 2,
      created_at: '2026-11-02T10:00:00Z',
      run_started_at: '2026-11-02T10:00:00Z',
      updated_at: '2026-11-02T11:00:00Z',
      conclusion: 'success',
    }
    expect(make({ runs: { total_count: 2, workflow_runs: [newer, rerun] } }).rows[0]?.attention).toBe('unattended-failure')
  })
  it('clears attention when a successful rerun of an older run follows a newer failed run on the same SHA', () => {
    const rerun = { ...run, run_attempt: 2, conclusion: 'success', run_started_at: '2026-11-03T10:00:00Z', updated_at: '2026-11-03T11:00:00Z' }
    const newer = { ...run, id: 2, created_at: '2026-11-02T10:00:00Z', run_started_at: '2026-11-02T10:00:00Z', updated_at: '2026-11-02T11:00:00Z' }
    expect(make({ runs: { total_count: 2, workflow_runs: [newer, rerun] } }).rows[0]?.attention).toBe('none')
  })
  it('does not treat drafts or cancelled runs as unattended failures', () => {
    expect(make({ pulls: [{ ...pr, draft: true }] }).rows[0]?.attention).toBe('none')
    expect(make({ runs: { total_count: 1, workflow_runs: [{ ...run, conclusion: 'cancelled' }] } }).rows[0]?.attention).toBe('none')
  })
  it('reports bounded history and rejects shell fragments as repository names', () => {
    expect(make({ runs: { total_count: 2, workflow_runs: [run] } }).limited).toBe(true)
    expect(Schema.is(repositorySchema)('acme/app;rm')).toBe(false)
    expect(Schema.is(repositorySchema)('--help')).toBe(false)
  })
})
