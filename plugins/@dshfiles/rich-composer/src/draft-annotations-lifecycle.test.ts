// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { DraftAnnotations, type DraftAnnotation } from './native/input/draft-annotations.ts'

it('persists comment edits and removals without clearing an unseen annotation from another browser', async () => {
  const records = new Map<number, DraftAnnotation>([[1, { id: 1, text: 'quote', source: 'step:1', comment: '' }]])
  const draft = new DraftAnnotations({
    load: async () => [...records.values()],
    patch: async ({ upsert, remove }) => {
      for (const id of remove) records.delete(id)
      for (const annotation of upsert) records.set(annotation.id, annotation)
    },
  })
  await vi.waitFor(() => expect(draft.snapshot()).toHaveLength(1))
  draft.setComment({ id: 1, comment: 'explain' })
  await vi.waitFor(() => expect(records.get(1)?.comment).toBe('explain'))
  records.set(2, { id: 2, text: 'another browser', comment: '', source: 'step:2' })
  draft.clear()
  await vi.waitFor(() => expect(records.has(1)).toBe(false))
  expect(records.get(2)?.text).toBe('another browser')
})
