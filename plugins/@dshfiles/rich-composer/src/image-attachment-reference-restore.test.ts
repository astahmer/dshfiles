// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UNDO_COMMAND, REDO_COMMAND } from 'lexical'
import { imageAttachmentReferences } from './native/image-attachment-references.ts'
import { SessionInputShell } from './native/input/facade.ts'
import type { DraftAttachmentId, InputTriggerController } from './native/contract/input.ts'

vi.mock('./native/input/editor/ReferenceChip.tsx', () => ({ ReferenceChip: () => null }))

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

const triggers = (): InputTriggerController => ({
  launcher: createSnapshotStore<string | null>(null),
  lexicon: createSnapshotStore<ReadonlyMap<'/' | '@', readonly string[]>>(new Map()),
  track: () => undefined,
  arbitrate: () => 'pass',
  onSpace: () => false,
  serializeReference: async () => '',
  adjudicate: async () => undefined,
  resolveClaim: async () => undefined,
  restoreReferences: () => [],
  openReference: () => false,
  toggleSource: () => undefined,
})

const shellWithRoot = () => {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  const shell = new SessionInputShell({
    actx: ctx,
    inputTriggers: triggers,
    defaultSink: async () => ({ kind: 'success' }),
    commandAttachments: { serialize: async () => [], release: () => undefined, unsupportedNotice: token => token },
  })
  const root = document.createElement('div')
  root.contentEditable = 'true'
  shell.editor.setRootElement(root)
  cleanups.push(() => shell.dispose())
  return { shell, root }
}

describe('restoring a queued image token', () => {
  it('never resurrects deleted image mentions through undo and redo', async () => {
    const { shell, root } = shellWithRoot()
    shell.setDraft('keep this text')
    shell.addFiles(imageAttachmentReferences([{ id: 'removed' }], 0), ['removed' as DraftAttachmentId])
    shell.removeAttachment('removed' as DraftAttachmentId)
    shell.editor.dispatchCommand(UNDO_COMMAND, undefined)
    await Promise.resolve()
    expect(shell.snapshot.attachmentIds).toEqual([])
    expect(root.querySelectorAll('[data-composer-chip="image-attachment"]')).toHaveLength(0)
    shell.editor.dispatchCommand(REDO_COMMAND, undefined)
    await Promise.resolve()
    expect(root.querySelectorAll('[data-composer-chip="image-attachment"]')).toHaveLength(0)
    shell.paste('new text')
    expect(shell.snapshot.draft).toContain('new text')
    shell.editor.dispatchCommand(UNDO_COMMAND, undefined)
    await Promise.resolve()
    expect(shell.snapshot.draft).not.toContain('new text')
    expect(shell.snapshot.draft).toContain('keep this text')
    shell.editor.dispatchCommand(REDO_COMMAND, undefined)
    await Promise.resolve()
    expect(shell.snapshot.draft).toContain('new text')
    expect(root.querySelectorAll('[data-composer-chip="image-attachment"]')).toHaveLength(0)
  })

  it('does not keep a removed image reference when a replacement image is pasted', () => {
    const { shell, root } = shellWithRoot()
    shell.addFiles(imageAttachmentReferences([{ id: 'old-image' }], 0), ['old-image' as DraftAttachmentId])
    expect(shell.removeAttachment('old-image' as DraftAttachmentId)).toBe(true)
    shell.addFiles(imageAttachmentReferences([{ id: 'replacement-image' }], 0), ['replacement-image' as DraftAttachmentId])

    expect(shell.snapshot.attachmentIds).toEqual(['replacement-image'])
    expect(root.querySelectorAll('[data-composer-chip="image-attachment"]')).toHaveLength(1)
    expect(shell.snapshot.occurrences.map(item => item.ref)).toEqual(['replacement-image'])
  })

  it('removes every mention of the deleted image, not other images or sources with the same ref', () => {
    const { shell } = shellWithRoot()
    const [image] = imageAttachmentReferences([{ id: 'removed-image' }], 0)
    if (image === undefined) throw new Error('missing image reference')
    const [other] = imageAttachmentReferences([{ id: 'retained-image' }], 1)
    if (other === undefined) throw new Error('missing retained image reference')
    shell.addFiles([image, image, other, { ...image, source: 'reference' }], [
      'removed-image' as DraftAttachmentId,
      'retained-image' as DraftAttachmentId,
    ])

    expect(shell.removeAttachment('missing-image' as DraftAttachmentId)).toBe(false)
    expect(shell.snapshot.occurrences).toHaveLength(4)
    expect(shell.removeAttachment('removed-image' as DraftAttachmentId)).toBe(true)
    expect(shell.snapshot.occurrences.map(item => [item.source, item.ref])).toEqual([
      ['image-attachment', 'retained-image'],
      ['reference', 'removed-image'],
    ])
  })

  it('renders it as the same attachment reference a normal composer message shows', () => {
    const { shell, root } = shellWithRoot()
    const text = 'look [Image 1]'
    shell.setDraft(text)
    const [reference] = imageAttachmentReferences([{ id: 'draft-image-1' }], 0)
    expect(reference).toBeDefined()
    if (reference === undefined) return

    const inserted = shell.insertReference(reference, {
      start: text.indexOf('[Image 1]'),
      end: text.indexOf('[Image 1]') + 9,
      draftRev: shell.state.getSnapshot().draftRev,
    })

    expect(inserted).toBe(true)
    expect(shell.state.getSnapshot().draft).toBe(`${text} `)
    expect(root.querySelectorAll('[data-composer-chip="image-attachment"]')).toHaveLength(1)
    expect(root.textContent).not.toContain('[Image 1]')
  })
})
