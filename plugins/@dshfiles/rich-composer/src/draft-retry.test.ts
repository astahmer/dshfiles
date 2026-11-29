// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { CommandId } from '@deepseek-ai/dsh-commands/brand'
import type { UseProjection } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionDrafts } from '@dshfiles/session-controller/draft-client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionInputShell } from './native/input/facade.ts'
import { InputHub } from './native/input/hub.ts'
import type { DraftAttachmentId, InputTriggerController, SubmitOutcome } from './native/contract/input.ts'
import { observeSessionDraft } from './session-draft-tracking.ts'
import { ComposerSendPipeline } from './composer-send-pipeline.ts'
import { StagedAccess } from './staged-access.ts'
import { ModeChip } from './mode-chip.tsx'
import { ModeChipCatalog, ModeChipModel } from './mode-chip-model.ts'

// Rendering is outside this routing test; keep the real Lexical nodes, facade and submit machine.
vi.mock('./native/input/editor/ReferenceChip.tsx', () => ({ ReferenceChip: () => null }))
vi.mock('./native/input/editor/CommandChip.tsx', () => ({ CommandChip: () => null }))
// The access chip's menu is drawn inline: each radio row is a button that picks its value, so the test drives the
// chip's own choice logic, not the menu kit.
vi.mock('@dshfiles/plugin-ui/components/ui/dropdown-menu', async () => {
  const React = await import('react')
  const Choose = React.createContext<(value: string) => void>(() => undefined)
  const Pass = (props: { readonly children?: ReactNode }) => React.createElement(React.Fragment, null, props.children)
  return {
    DropdownMenu: Pass,
    DropdownMenuTrigger: Pass,
    DropdownMenuContent: Pass,
    DropdownMenuLabel: Pass,
    DropdownMenuSeparator: () => null,
    DropdownMenuRadioGroup: (props: { readonly onValueChange: (value: string) => void; readonly children?: ReactNode }) =>
      React.createElement(Choose.Provider, { value: props.onValueChange }, props.children),
    DropdownMenuRadioItem: (props: { readonly value: string; readonly children?: ReactNode }) => {
      const choose = React.useContext(Choose)
      return React.createElement('button', { type: 'button', 'data-option': props.value, onClick: () => choose(props.value) }, props.children)
    },
  }
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function fixture(options: { readonly blank?: boolean } = {}) {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  // SAFETY: the sink only reads the identity and blankness and passes this opaque face to the injected conversation seam.
  const session = { sessionId: 'session-retry' as SessionId, getSnapshot: () => ({ blank: options.blank ?? true }) } as unknown as SessionFace
  const update = vi.fn<SessionDrafts['update']>()
  const retry = vi.fn(async () => session.sessionId)
  const drafts: SessionDrafts = {
    list: createSnapshotStore({}),
    create: vi.fn<SessionDrafts['create']>(),
    update,
    stageModel: vi.fn<SessionDrafts['stageModel']>(),
    stagePreset: vi.fn<SessionDrafts['stagePreset']>(),
    retry,
    whenCreated: vi.fn(async () => undefined),
  }
  const send = vi.fn(async (_session: SessionFace, _text: string): Promise<SubmitOutcome> => ({ kind: 'success' }))
  ctx.provide('sessionDrafts', drafts)
  ctx.provide('conversation', { sendSession: send })
  const release = vi.fn()
  const readiness = vi.fn(() => {
    throw new Error('Local submission retention must not await history readiness before retry')
  })
  const retain = vi.fn(() => ({
    release,
    get ready() {
      return readiness()
    },
  }))
  ctx.provide('sessions', { binding: () => ({ session }), retain })
  const hub = new InputHub(ctx, key => key)
  const outcome = Promise.withResolvers<SubmitOutcome>()
  const serialized = Promise.withResolvers<string>()
  const serializeReference = vi.fn(() => serialized.promise)
  const triggers: InputTriggerController = {
    launcher: createSnapshotStore<string | null>(null),
    lexicon: createSnapshotStore<ReadonlyMap<'/' | '@', readonly string[]>>(new Map()),
    track: () => undefined,
    arbitrate: () => 'pass',
    onSpace: () => false,
    restoreReferences: () => [],
    serializeReference,
    adjudicate: async () => undefined,
    resolveClaim: async () => undefined,
    openReference: () => false,
    toggleSource: () => undefined,
  }
  const shell = new SessionInputShell({
    actx: ctx,
    inputTriggers: () => triggers,
    defaultSink: (text, attachments, mode, signal, accept) => {
      // Exercise this package's real routing boundary, not a copy of its materialization logic.
      const pending = hub['sink'](session, text, attachments, mode, signal, accept)
      void pending.then(outcome.resolve, outcome.reject)
      return pending
    },
    commandAttachments: { serialize: async () => [], release: () => undefined, unsupportedNotice: token => token },
  })
  cleanups.push(() => {
    shell.dispose()
  })
  cleanups.push(observeSessionDraft({ state: shell.state, update: content => drafts.update(session.sessionId, content) }))
  return { session, drafts, update, retry, send, shell, outcome, serialized, serializeReference, retain, release, readiness }
}

describe('new-thread send preparers', () => {
  it('send the first message of a blank Session as the preparers rewrote it', async () => {
    cleanups.push(ComposerSendPipeline.bind(() => [{ id: 'agent', prepare: async ({ text }) => ({ text: `Work as @x.\n\n---\n\n${text}` }) }]))
    const { send, shell, outcome } = fixture()
    shell.setDraft({ text: 'Fix the build', references: [] })
    shell.submit()
    await expect(outcome.promise).resolves.toEqual({ kind: 'success' })
    expect(send.mock.calls[0]?.[1]).toBe('Work as @x.\n\n---\n\nFix the build')
  })

  it("leave a started thread's messages as typed", async () => {
    const prepare = vi.fn(async () => ({ text: 'rewritten' }))
    cleanups.push(ComposerSendPipeline.bind(() => [{ id: 'agent', prepare }]))
    const { send, shell, outcome } = fixture({ blank: false })
    shell.setDraft({ text: 'Next step', references: [] })
    shell.submit()
    await expect(outcome.promise).resolves.toEqual({ kind: 'success' })
    expect(prepare).not.toHaveBeenCalled()
    expect(send.mock.calls[0]?.[1]).toBe('Next step')
  })
})

describe('file access staged before the first message (round ten R2)', () => {
  it('applies it before the prompt', async () => {
    const order: string[] = []
    cleanups.push(
      StagedAccess.bind(async (_session, line) => {
        order.push(line)
        return null
      }),
    )
    StagedAccess.stage('session-retry', 'read-only')
    cleanups.push(() => void StagedAccess.stage('session-retry', undefined))
    const { send, shell, outcome } = fixture()
    send.mockImplementation(async () => {
      order.push('prompt')
      return { kind: 'success' }
    })
    shell.setDraft({ text: 'Look around', references: [] })
    shell.submit()
    await expect(outcome.promise).resolves.toEqual({ kind: 'success' })
    expect(order).toEqual(['/permission read-only', 'prompt'])
  })

  it('refuses the send and keeps the draft when it cannot be applied', async () => {
    cleanups.push(StagedAccess.bind(async () => 'session is not open'))
    StagedAccess.stage('session-retry', 'read-only')
    cleanups.push(() => void StagedAccess.stage('session-retry', undefined))
    const { send, shell, outcome } = fixture()
    shell.setDraft({ text: 'Look around', references: [] })
    shell.submit()
    await expect(outcome.promise).resolves.toMatchObject({ kind: 'error', text: expect.stringContaining('session is not open') })
    expect(send).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(shell.snapshot.phase).toBe('plain'))
    expect(shell.snapshot.draft).toBe('Look around')
  })

  it('refuses the send when the command ran but reported its own error (PR #271 review)', async () => {
    // Stock rc.2 settles a removed preset as a successful RPC whose CommandExecution carries `result.kind: 'error'`.
    const execution = { commandId: CommandId('command-1'), result: { kind: 'error' as const, text: 'Unknown permission preset: team-review.' } }
    cleanups.push(StagedAccess.bind(async (_session, line) => ModeChipModel.commandFailure(line, execution)))
    StagedAccess.stage('session-retry', 'team-review')
    cleanups.push(() => void StagedAccess.stage('session-retry', undefined))
    const { send, shell, outcome } = fixture()
    shell.setDraft({ text: 'Look around', references: [] })
    shell.submit()
    await expect(outcome.promise).resolves.toMatchObject({ kind: 'error', text: expect.stringContaining('Unknown permission preset: team-review') })
    expect(send).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(shell.snapshot.phase).toBe('plain'))
    expect(shell.snapshot.draft).toBe('Look around')
    expect(StagedAccess.get('session-retry')).toBe('team-review')
  })

  it('sends once with the newer choice after an RPC failure, not the stale staged one (PR #271 review)', async () => {
    let down = true
    const lines: string[] = []
    cleanups.push(
      StagedAccess.bind(async (_session, line) => {
        if (down) return 'the Host did not answer'
        lines.push(line)
        return null
      }),
    )
    StagedAccess.stage('session-retry', 'read-only')
    cleanups.push(() => void StagedAccess.stage('session-retry', undefined))
    const catalog = new ModeChipCatalog({
      catalog: async () => ({
        ok: true as const,
        value: {
          options: [
            { value: 'read-only', name: 'read-only' },
            { value: 'workspace-write', name: 'workspace-write' },
            { value: 'team-review', name: 'team-review' },
          ],
          defaultOptions: [],
          defaultPreset: 'workspace-write',
        },
      }),
      onCatalogChanged: () => () => undefined,
      run: async () => null,
    })
    cleanups.push(() => catalog.dispose())
    const host = {
      catalog: async () => ({ ok: false as const, error: { message: 'unused' } }),
      onCatalogChanged: () => () => undefined,
      run: vi.fn(async () => null),
    }
    const permissions = { currentValue: 'workspace-write' }
    // SAFETY: the chip reads two projections; the Session exists, so `permissions` holds the Host's current access and
    // plan mode is not composed.
    const useProjection = ((key: 'permissions' | 'plan', select?: (value: typeof permissions | undefined) => boolean | undefined) => {
      const value = key === 'permissions' ? permissions : undefined
      return select === undefined ? value : select(value)
    }) as unknown as UseProjection
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    cleanups.push(() => act(() => root.unmount()))
    await act(async () => {
      root.render(createElement(ModeChip, { sessionId: 'session-retry', locked: false, useProjection, host, catalog }))
      await catalog.refresh()
    })
    const { send, shell, outcome } = fixture()
    shell.setDraft({ text: 'Look around', references: [] })
    shell.submit()
    await expect(outcome.promise).resolves.toMatchObject({ kind: 'error' })
    await vi.waitFor(() => expect(shell.snapshot.phase).toBe('plain'))
    expect(send).not.toHaveBeenCalled()

    down = false
    const option = container.querySelector<HTMLButtonElement>('[data-option="team-review"]')
    expect(option).not.toBeNull()
    await act(async () => option?.click())
    await vi.waitFor(() => expect(StagedAccess.get('session-retry')).toBeUndefined())
    shell.submit()
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    expect(lines).toEqual(['/permission team-review'])
    expect(host.run).not.toHaveBeenCalled()
  })
})

describe('draft retry after the real composer clears its outgoing content', () => {
  it('retains the session through both draft creation and send admission', async () => {
    const { drafts, send, shell, outcome, release } = fixture()
    const created = Promise.withResolvers<void>()
    const admitted = Promise.withResolvers<{ kind: 'success' }>()
    vi.mocked(drafts.whenCreated).mockReturnValue(created.promise)
    send.mockReturnValue(admitted.promise)
    shell.setDraft({ text: 'Pending first send', references: [] })
    shell.submit()
    expect(drafts.whenCreated).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
    created.resolve()
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    expect(release).not.toHaveBeenCalled()
    admitted.resolve({ kind: 'success' })
    await expect(outcome.promise).resolves.toEqual({ kind: 'success' })
    expect(release).toHaveBeenCalledOnce()
  })

  it('re-admits attachment-only content before retrying failed creation', async () => {
    const { session, update, retry, send, shell, outcome, retain, release, readiness } = fixture()
    // SAFETY: a synthetic draft attachment identity; no upload or attachment bytes are needed by this routing test.
    const attachment = 'draft-attachment-retry' as DraftAttachmentId
    shell.actions.addAttachments([attachment])
    expect(update).toHaveBeenLastCalledWith(session.sessionId, { text: '', hasAttachments: true })
    update.mockClear()
    shell.submit()
    await expect(outcome.promise).resolves.toEqual({ kind: 'success' })
    await vi.waitFor(() => expect(shell.snapshot.attachmentIds).toEqual([]))
    // The composer keeps the attachment until the Host accepts it, then the observed draft empties.
    expect(update.mock.calls).toEqual([
      [session.sessionId, { text: '', hasAttachments: true }],
      [session.sessionId, { text: '', hasAttachments: false }],
    ])
    expect(update.mock.invocationCallOrder[0]).toBeLessThan(retry.mock.invocationCallOrder[0]!)
    expect(send).toHaveBeenCalledOnce()
    expect(retain).toHaveBeenCalledExactlyOnceWith(session.sessionId, { source: 'controllerOperation' })
    expect(release).toHaveBeenCalledOnce()
    expect(readiness).not.toHaveBeenCalled()
  })

  it('re-admits serialized references before retrying failed selection while the editor holds the sent draft', async () => {
    const { session, drafts, update, retry, send, shell, outcome, serialized, serializeReference } = fixture()
    shell.setDraft({
      text: '@file',
      references: [{ source: 'files', ref: '/synthetic/file.ts', label: 'file', clipboardText: '@file', offset: 0, length: 5 }],
    })
    update.mockClear()
    shell.submit()
    expect(serializeReference).toHaveBeenCalledOnce()
    expect(shell.snapshot.phase).toBe('sending')
    expect(shell.snapshot.draft).toBe('@file')
    expect(update).not.toHaveBeenCalled()
    expect(drafts.retry).not.toHaveBeenCalled()
    serialized.resolve('Serialized reference payload')
    await expect(outcome.promise).resolves.toEqual({ kind: 'success' })
    expect(update).toHaveBeenNthCalledWith(1, session.sessionId, { text: 'Serialized reference payload', hasAttachments: false })
    expect(update.mock.invocationCallOrder[0]).toBeLessThan(retry.mock.invocationCallOrder[0]!)
    expect(send).toHaveBeenCalledOnce()
    // The accepted send clears the editor; re-admission never wrote the payload into it.
    await vi.waitFor(() => expect(shell.snapshot.draft).toBe(''))
  })
})
