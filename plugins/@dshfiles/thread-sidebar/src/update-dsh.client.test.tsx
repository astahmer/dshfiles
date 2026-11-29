// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import type { UpdateCheckView } from '@dshfiles/jj-integration/api'
import { afterEach, describe, expect, it, vi } from 'vitest'

const NOW = Date.UTC(2026, 10, 29, 12)
/** What the mocked Host answers to the update check. */
interface MockedHost {
  check: UpdateCheckView | undefined
}
const state: MockedHost = { check: undefined }

vi.mock('@dshfiles/dshx/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@dshfiles/dshx/client')>()),
  useApi: () => ({ updateCheck: async () => state.check, updateApply: async () => ({ check: state.check }) }),
}))

const { UpdateDshSection } = await import('./update-dsh.js')

const check = (patch: Partial<UpdateCheckView> = {}): UpdateCheckView => ({
  checkout: { path: '/Users/someone/dev/dshfiles', workspace: 'default', bookmark: 'main', remote: 'origin' },
  unavailable: null,
  fetch: { status: 'fetched', message: null, at: NOW },
  origin: 'same',
  target: null,
  incoming: [],
  incomingCount: 0,
  localOnly: 0,
  plan: null,
  planError: null,
  canApply: false,
  blocked: null,
  commands: [],
  job: null,
  ...patch,
})

afterEach(() => {
  cleanup()
  state.check = undefined
})

describe('Settings › Update DSH (round ten R12)', () => {
  it('never says up to date over diverged history, lists the facts as items and draws backticked commands as code', async () => {
    state.check = check({
      origin: 'diverged',
      localOnly: 1,
      blocked: 'main and main@origin have diverged. Rebase it (`jj rebase -b main -d main@origin`), then check again.',
    })
    render(<UpdateDshSection />)
    await waitFor(() =>
      expect(screen.getByTestId('update-dsh-headline').textContent).toBe(
        'Cannot update: main has diverged from origin. Rebase or push your local work, then check again',
      ),
    )
    // The status line was one break-all paragraph with the raw path; each fact is now its own item.
    const facts = within(screen.getByTestId('update-dsh-facts')).getAllByRole('listitem')
    expect(facts.length).toBeGreaterThanOrEqual(3)
    expect(screen.getByTestId('update-dsh-facts').className).not.toContain('break-all')
    expect(screen.getByTestId('update-dsh-facts').textContent).toContain('1 local revision not on origin')
    const blocked = screen.getByTestId('update-dsh-blocked')
    expect(blocked.textContent).not.toContain('`')
    expect(blocked.querySelector('code')?.textContent).toBe('jj rebase -b main -d main@origin')
  })
})
