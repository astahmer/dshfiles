// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { DraftAnnotations, type DraftAnnotation, type DraftAnnotationPersistence } from './native/input/draft-annotations.ts'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Effect } from 'effect'
import { HostContext } from '@dshfiles/dshx/effect'
import { AnnotationsPill } from './native/skeleton/AnnotationsPill.tsx'
import { draftAnnotationHandlers, patchDraftAnnotations, readDraftAnnotations } from './draft-annotations-host.ts'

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
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBe('unavailable'))
  fail = false
  draft.retry()
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBe(null))
  expect(draft.snapshot()[0]?.text).toBe('keep me')
  expect(patch).toHaveBeenCalledTimes(2)
})

it('shows capacity recovery, and removal unblocks saving without dropping an unseen annotation', async () => {
  const ctx = new Context()
  await patchDraftAnnotations(ctx, { sessionId: 'capacity', upsert: Array.from({ length: 199 }, (_, i) => item(i + 1)), remove: [] })
  const draft = new DraftAnnotations(port(ctx, 'capacity'))
  await vi.waitFor(() => expect(draft.snapshot()).toHaveLength(199))
  // Another browser fills the last slot after this browser hydrates.
  await patchDraftAnnotations(ctx, { sessionId: 'capacity', upsert: [item(999)], remove: [] })
  draft.add({ text: 'one too many', source: '' })
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBe('capacity'))
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    flushSync(() => root.render(createElement(AnnotationsPill, { annotations: draft, t: key => key })))
    expect(container.textContent).toContain('Remove some annotations, then retry.')
    expect(container.textContent).not.toContain('Host update')
  } finally { root.unmount() }
  draft.remove(1)
  await vi.waitFor(async () => expect((await readDraftAnnotations(ctx, 'capacity')).some(note => note.text === 'one too many')).toBe(true))
  expect(await readDraftAnnotations(ctx, 'capacity')).toHaveLength(200)
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBeNull())
  expect((await readDraftAnnotations(ctx, 'capacity')).some(note => note.text === 'one too many')).toBe(true)
  expect((await readDraftAnnotations(ctx, 'capacity')).some(note => note.id === 999)).toBe(true)
  ctx.fiber.dispose()
})

it('preserves pending edits across transient offline failures and a later retry', async () => {
  const ctx = new Context()
  await patchDraftAnnotations(ctx, { sessionId: 'offline', upsert: [item(1)], remove: [] })
  const host = port(ctx, 'offline')
  let offline = true
  const draft = new DraftAnnotations({
    load: host.load,
    patch: input => offline ? Promise.reject(new Error('private transport details')) : host.patch(input),
  })
  await vi.waitFor(() => expect(draft.snapshot()).toHaveLength(1))
  draft.setComment({ id: 1, comment: 'first edit' })
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBe('unavailable'))
  draft.setComment({ id: 1, comment: 'latest edit' })
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBe('unavailable'))
  draft.add({ text: 'offline addition', source: 'step:4' })
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBe('unavailable'))
  await patchDraftAnnotations(ctx, { sessionId: 'offline', upsert: [item(999)], remove: [] })
  offline = false
  draft.retry()
  await vi.waitFor(async () => expect(await readDraftAnnotations(ctx, 'offline')).toHaveLength(3))
  await vi.waitFor(() => expect(draft.saveError.getSnapshot()).toBeNull())
  const stored = await readDraftAnnotations(ctx, 'offline')
  expect(stored).toHaveLength(3)
  expect(stored.find(note => note.id === 1)?.comment).toBe('latest edit')
  expect(stored.find(note => note.id === 999)).toEqual(item(999))
  expect(stored.some(note => note.text === 'offline addition')).toBe(true)
  ctx.fiber.dispose()
})

it('exposes size rejection as a typed Effect failure, not a defect', async () => {
  const ctx = new Context()
  const result = await Effect.runPromise(draftAnnotationHandlers.patch({
    sessionId: 'size', upsert: Array.from({ length: 20 }, (_, i) => ({ ...item(i + 1), text: 'x'.repeat(20_000) })), remove: [],
  }).pipe(
    Effect.catchTag('DraftAnnotationSaveFailure', error => Effect.succeed(error.reason)),
    Effect.provideService(HostContext, { ctx, packageId: '@dshfiles/rich-composer' }),
  ))
  expect(result).toBe('size')
  expect(await readDraftAnnotations(ctx, 'size')).toEqual([])
  ctx.fiber.dispose()
})

it('maps a storage rejection to a bounded typed recovery without exposing raw errors', async () => {
  const ctx = new Context()
  records.set('draft-annotations/v1/corrupt', { invalid: 'private file path or stack' })
  const result = await Effect.runPromise(draftAnnotationHandlers.list({ sessionId: 'corrupt' }).pipe(
    Effect.catchTag('DraftAnnotationSaveFailure', error => Effect.succeed({ reason: error.reason, message: error.message })),
    Effect.provideService(HostContext, { ctx, packageId: '@dshfiles/rich-composer' }),
  ))
  expect(result).toEqual({ reason: 'unavailable', message: expect.stringContaining('storage-domain row') })
  expect(JSON.stringify(result)).not.toContain('private file path')
  ctx.fiber.dispose()
})
