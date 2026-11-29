// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { DraftAnnotations, type DraftAnnotation, type DraftAnnotationPersistence } from './native/input/draft-annotations.ts'
import { patchDraftAnnotations, readDraftAnnotations } from './draft-annotations-host.ts'

const records = new Map<string, unknown>()
vi.mock('@dshfiles/dshx/host', () => ({ pluginStorage: () => ({
  get: async (key: string) => records.has(key) ? { value: records.get(key) } : undefined,
  set: async (key: string, value: unknown) => { records.set(key, structuredClone(value)) },
  delete: async (key: string) => records.delete(key),
}) }))
const item = (id: number): DraftAnnotation => ({ id, text: `quote ${id}`, comment: '', source: 'step:3' })
const port = (ctx: Context, sessionId: string): DraftAnnotationPersistence => ({
  load: () => readDraftAnnotations(ctx, sessionId),
  patch: input => patchDraftAnnotations(ctx, { sessionId, ...input }),
})
it('restores pending annotations after browser recreation, and removes only accepted items', async () => {
  const ctx = new Context()
  const first = new DraftAnnotations(port(ctx, 'refresh'))
  first.add({ text: 'quote', comment: 'fix this', source: 'step:3' })
  await vi.waitFor(async () => expect(await readDraftAnnotations(ctx, 'refresh')).toEqual(first.snapshot()))
  const restored = new DraftAnnotations(port(ctx, 'refresh'))
  await vi.waitFor(() => expect(restored.snapshot()).toEqual(first.snapshot()))
  restored.clear()
  await vi.waitFor(async () => expect(await readDraftAnnotations(ctx, 'refresh')).toEqual([]))
  ctx.fiber.dispose()
})
it('merges mutations during hydration without erasing persisted notes', async () => {
  const loaded = Promise.withResolvers<readonly DraftAnnotation[]>()
  const patch = vi.fn(async () => undefined)
  const draft = new DraftAnnotations({ load: () => loaded.promise, patch })
  draft.add({ text: 'new', source: 'new-step' })
  loaded.resolve([item(1)])
  await vi.waitFor(() => expect(draft.snapshot()).toHaveLength(2))
  expect(patch.mock.calls).toHaveLength(1)
})
it('serializes simultaneous browser writes and isolates threads', async () => {
  const ctx = new Context()
  await Promise.all([1, 2].map(id => patchDraftAnnotations(ctx, { sessionId: 'concurrent', upsert: [item(id)], remove: [] })))
  expect(await readDraftAnnotations(ctx, 'concurrent')).toEqual([item(1), item(2)])
  await patchDraftAnnotations(ctx, { sessionId: 'concurrent', upsert: [], remove: [1] })
  expect(await readDraftAnnotations(ctx, 'concurrent')).toEqual([item(2)])
  expect(await readDraftAnnotations(ctx, 'other')).toEqual([])
  ctx.fiber.dispose()
})
it('keeps failed writes retryable and visibly unsaved', async () => {
  let fail = true
  const patch = vi.fn(async () => { if (fail) throw new Error('offline') })
  const draft = new DraftAnnotations({ load: async () => [], patch })
  draft.add({ text: 'keep me', source: '' })
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBe(true))
  fail = false
  draft.retry()
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBe(false))
  expect(draft.snapshot()[0]?.text).toBe('keep me')
  expect(patch).toHaveBeenCalledTimes(2)
})
