import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import type { ModelCatalog, ModelSelection } from '@deepseek-ai/dsh-api-session-controller/types'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm/brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ContextPressureProjection } from '@deepseek-ai/dsh-token-meter/client'
import { RemoteError, type TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionDraft, SessionDrafts } from '@dshfiles/session-controller/draft-client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelCatalogDirectory } from '../src/native/catalog.ts'
import { ModelDirectory, type HandoffChoice, type HandoffQuestion } from '../src/native/directory.ts'

// SAFETY: branding only; the RPC seam receives the same identity the client draft owns.
const sessionId = 'session-local-model' as SessionId
const initial = { provider: 'provider', model: 'first' }
const chosen = { provider: 'provider', model: 'second', reasoningEffort: ReasoningEffortId('high') }
const catalogValue: ModelCatalog = {
  default: initial,
  routableProviders: ['provider'],
  groups: [
    {
      id: 'provider',
      name: 'Provider',
      models: [
        { id: 'first', name: 'First' },
        {
          id: 'second',
          name: 'Second',
          reasoning: {
            defaultEffort: 'low',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High' },
            ],
          },
        },
      ],
    },
  ],
  failures: [],
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function fixture(local = true) {
  const ctx = new Context()
  const modelCatalog = vi.fn(async () => ({ ok: true as const, value: catalogValue }))
  const disposeRemote = ctx.provide('remote', { session: { modelCatalog } })
  const catalog = new ModelCatalogDirectory(ctx)
  const projected = createSnapshotStore<ModelSelectionProjection | undefined>(undefined)
  const pressure = createSnapshotStore<ContextPressureProjection | undefined>(undefined)
  const list = createSnapshotStore<Readonly<Record<string, SessionDraft>>>({
    [sessionId]: { sessionId, local, preview: '' },
  })
  const stageModel = vi.fn((id: SessionId, model: ModelSelection) => {
    const draft = list.getSnapshot()[id]
    if (!draft?.local) return false
    list.set({ ...list.getSnapshot(), [id]: { ...draft, model } })
    return true
  })
  const drafts: SessionDrafts = {
    list,
    stageModel,
    stagePreset: () => false,
    create: () => {
      throw new Error('selection must not create a draft')
    },
    update: () => {
      throw new Error('selection must not add content')
    },
    whenCreated: async () => {},
    retry: async () => sessionId,
  }
  const operations: string[] = []
  const resolveContextWindow = vi.fn(async (route: Pick<ModelSelection, 'provider' | 'model'>): Promise<number | null> =>
    route.model === 'first' ? 1_000_000 : 128_000,
  )
  const compact = vi.fn(async () => {
    operations.push('compact')
    return true
  })
  const confirmHandoff = vi.fn(async (_question: HandoffQuestion): Promise<HandoffChoice> => {
    operations.push('ask')
    return 'compact'
  })
  const selectModel = vi.fn<TypertClientRemote['session']['selectModel']>(async selection => {
    operations.push('select')
    return { ok: true, value: { selected: selection } }
  })
  const directory = new ModelDirectory(
    { selectModel },
    sessionId,
    () => true,
    catalog,
    projected,
    pressure,
    () => true,
    resolveContextWindow,
    compact,
    confirmHandoff,
    undefined,
    drafts,
  )
  cleanups.push(() => {
    directory.dispose()
    disposeRemote()
  })
  return {
    catalog,
    compact,
    confirmHandoff,
    directory,
    drafts,
    list,
    modelCatalog,
    operations,
    pressure,
    projected,
    resolveContextWindow,
    selectModel,
    stageModel,
  }
}

describe('shared model directory', () => {
  it('loads the default without a Host projection and stages model plus effort without an RPC', async () => {
    const { directory, list, selectModel, stageModel } = fixture()
    expect((await directory.load()).current).toEqual(initial)
    expect(directory.store.getSnapshot().status).toBe('ready')
    await expect(directory.select(chosen)).resolves.toEqual({ ok: true, value: undefined })
    expect(stageModel).toHaveBeenCalledExactlyOnceWith(sessionId, chosen)
    expect(list.getSnapshot()[sessionId]?.model).toEqual(chosen)
    expect(directory.store.getSnapshot()).toMatchObject({ current: chosen, retainedEffort: 'High', status: 'ready', routable: true })
    expect(selectModel).not.toHaveBeenCalled()
  })

  it('retains staged selection across connection reset and catalog replacement', async () => {
    const { catalog, directory, list, selectModel } = fixture()
    await directory.load()
    await directory.select(chosen)
    catalog.connectionReset()
    directory.resetConnected()
    expect(directory.store.getSnapshot().current).toEqual(chosen)
    expect(list.getSnapshot()[sessionId]?.model).toEqual(chosen)
    await directory.load()
    expect(directory.store.getSnapshot()).toMatchObject({ current: chosen, retainedEffort: 'High', status: 'ready' })
    expect(selectModel).not.toHaveBeenCalled()
  })

  it('observes staged state shared by another entry and retains unavailable models', async () => {
    const { directory, drafts, selectModel } = fixture()
    await directory.load()
    const unavailable = { provider: 'gone', model: 'missing', reasoningEffort: 'custom' }
    drafts.stageModel(sessionId, unavailable)
    expect(directory.store.getSnapshot()).toMatchObject({ current: unavailable, retainedEffort: 'custom', routable: false })
    expect(selectModel).not.toHaveBeenCalled()
  })

  it('leaves real Host selection and projection ownership unchanged', async () => {
    const { directory, projected, selectModel, stageModel } = fixture(false)
    await directory.load()
    expect(directory.store.getSnapshot().status).toBe('loading')
    projected.set({ lastUsed: null, next: initial })
    await directory.select(chosen)
    expect(stageModel).toHaveBeenCalledExactlyOnceWith(sessionId, chosen)
    expect(selectModel).toHaveBeenCalledExactlyOnceWith({ sessionId, ...chosen })
    expect(directory.store.getSnapshot().current).toEqual(initial)
    projected.set({ lastUsed: null, next: chosen })
    expect(directory.store.getSnapshot().current).toEqual(chosen)
  })

  it('asks, then compacts before selecting when a smaller target is near the projected pressure', async () => {
    const { compact, confirmHandoff, directory, operations, pressure, projected, resolveContextWindow, selectModel } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    pressure.set({ contextWindow: 1_000_000, projectedTokens: 110_000 })

    await directory.select(chosen)

    expect(resolveContextWindow).toHaveBeenNthCalledWith(1, { provider: 'provider', model: 'first' })
    expect(resolveContextWindow).toHaveBeenNthCalledWith(2, { provider: 'provider', model: 'second' })
    expect(confirmHandoff).toHaveBeenCalledExactlyOnceWith({
      currentName: 'First',
      targetName: 'Second',
      projectedTokens: 110_000,
      targetContextWindow: 128_000,
    })
    expect(compact).toHaveBeenCalledExactlyOnceWith()
    expect(operations).toEqual(['ask', 'compact', 'select'])
    expect(selectModel).toHaveBeenCalledExactlyOnceWith({ sessionId, ...chosen })
  })

  it('switches without compacting when the user picks Switch only', async () => {
    const { compact, confirmHandoff, directory, operations, pressure, projected, selectModel } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    pressure.set({ contextWindow: 1_000_000, projectedTokens: 110_000 })
    confirmHandoff.mockResolvedValueOnce('switch')

    await expect(directory.select(chosen)).resolves.toEqual({ ok: true, value: undefined })

    expect(compact).not.toHaveBeenCalled()
    expect(operations).toEqual(['select'])
    expect(selectModel).toHaveBeenCalledExactlyOnceWith({ sessionId, ...chosen })
  })

  it('keeps the route and compacts nothing when the user cancels the question', async () => {
    const { compact, confirmHandoff, directory, pressure, projected, selectModel } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    pressure.set({ contextWindow: 1_000_000, projectedTokens: 110_000 })
    confirmHandoff.mockResolvedValueOnce('cancel')

    const result = await directory.select(chosen)

    expect(result.ok ? undefined : result.error.code).toBe('gateway/cancelled')
    expect(compact).not.toHaveBeenCalled()
    expect(selectModel).not.toHaveBeenCalled()
    expect(directory.store.getSnapshot()).toMatchObject({ current: initial, status: 'ready', pending: null, error: null })
  })

  it.each([
    ['below the target threshold', { contextWindow: 1_000_000, projectedTokens: 102_399 }],
    ['stale route pressure', { contextWindow: 128_000, projectedTokens: 110_000 }],
  ])('skips handoff compaction for %s', async (_reason, pressureValue) => {
    const { compact, confirmHandoff, directory, operations, pressure, projected } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    pressure.set(pressureValue)

    await directory.select(chosen)

    expect(confirmHandoff).not.toHaveBeenCalled()
    expect(compact).not.toHaveBeenCalled()
    expect(operations).toEqual(['select'])
  })

  it('ignores a malformed context pressure projection', async () => {
    const { compact, directory, operations, pressure, projected } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    // SAFETY: the projection payload is exactly what the decode under test rejects.
    pressure.set({ contextWindow: '1_000_000', projectedTokens: 110_000 } as unknown as ContextPressureProjection)

    await directory.select(chosen)

    expect(compact).not.toHaveBeenCalled()
    expect(operations).toEqual(['select'])
  })

  it('strips properties the context pressure projection does not declare', async () => {
    const { compact, directory, operations, pressure, projected } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    // SAFETY: the extra property is exactly what the decode under test strips.
    pressure.set({ contextWindow: 1_000_000, projectedTokens: 110_000, sampledAt: 1_700_000_000_000 } as unknown as ContextPressureProjection)

    await directory.select(chosen)

    expect(compact).toHaveBeenCalledExactlyOnceWith()
    expect(operations).toEqual(['ask', 'compact', 'select'])
  })

  it('keeps native selection behavior when route capacity is unknown', async () => {
    const { compact, directory, operations, pressure, projected, resolveContextWindow } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    pressure.set({ contextWindow: 1_000_000, projectedTokens: 110_000 })
    resolveContextWindow.mockResolvedValue(null)

    await directory.select(chosen)

    expect(compact).not.toHaveBeenCalled()
    expect(operations).toEqual(['select'])
  })

  it('leaves the route unchanged when manual compaction fails', async () => {
    const { compact, directory, pressure, projected, selectModel } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    pressure.set({ contextWindow: 1_000_000, projectedTokens: 110_000 })
    compact.mockRejectedValueOnce(new Error('Compaction failed'))

    await expect(directory.select(chosen)).rejects.toThrow('Compaction failed')

    expect(selectModel).not.toHaveBeenCalled()
    expect(directory.store.getSnapshot()).toMatchObject({ current: initial, status: 'error', pending: null, error: 'Compaction failed' })
  })

  it('preserves real Host selection failures without changing the projection', async () => {
    const { directory, projected, selectModel } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    const failure = { ok: false as const, error: new RemoteError('session/writer-held', 'Session is in use', { sessionId }) }
    selectModel.mockResolvedValueOnce(failure)
    await expect(directory.select(chosen)).resolves.toEqual(failure)
    expect(directory.store.getSnapshot()).toMatchObject({ current: initial, status: 'error', pending: null, error: 'session/writer-held: Session is in use' })
  })

  it('keeps a selection failure when an unrelated input changes', async () => {
    const { directory, pressure, projected, selectModel } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    selectModel.mockResolvedValueOnce({ ok: false as const, error: new RemoteError('session/writer-held', 'Session is in use', { sessionId }) })
    await directory.select(chosen)
    pressure.set({ contextWindow: 1_000_000, projectedTokens: 10_000 })
    expect(directory.store.getSnapshot()).toMatchObject({ status: 'error', error: 'session/writer-held: Session is in use' })
  })

  it('stays selecting while the catalog reloads under an in-flight selection', async () => {
    const { catalog, directory, projected, selectModel } = fixture(false)
    await directory.load()
    projected.set({ lastUsed: null, next: initial })
    let settle: () => void = () => {}
    selectModel.mockImplementationOnce(
      selection =>
        new Promise(resolve => {
          settle = () => resolve({ ok: true, value: { selected: selection } })
        }),
    )
    const selecting = directory.select(chosen)
    await vi.waitFor(() => expect(selectModel).toHaveBeenCalled())
    catalog.refresh()
    await directory.load()
    expect(directory.store.getSnapshot()).toMatchObject({ status: 'selecting', pending: chosen })
    settle()
    await selecting
    expect(directory.store.getSnapshot()).toMatchObject({ status: 'ready', pending: null })
  })

  it('uses the Host once a local draft materializes, and unsubscribes on disposal', async () => {
    const { directory, list, projected, selectModel } = fixture()
    await directory.load()
    await directory.select(chosen)
    list.set({ [sessionId]: { sessionId, local: false, preview: 'typed', model: chosen } })
    projected.set({ lastUsed: null, next: chosen })
    await directory.select(initial)
    expect(selectModel).toHaveBeenCalledExactlyOnceWith({ sessionId, ...initial })
    directory.dispose()
    const snapshot = directory.store.getSnapshot()
    list.set({})
    projected.set({ lastUsed: null, next: initial })
    expect(directory.store.getSnapshot()).toBe(snapshot)
  })
})
