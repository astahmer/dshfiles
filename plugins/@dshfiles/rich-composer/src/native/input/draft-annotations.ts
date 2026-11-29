import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { Context } from '@deepseek-ai/cordis'
import { createApiClient } from '@dshfiles/dshx/client'
import { draftAnnotationsApi, annotationSaveReason, type AnnotationSaveReason } from '../../draft-annotations-api.js'

export interface DraftAnnotationPersistence {
  load(): Promise<readonly DraftAnnotation[]>
  patch(input: { readonly upsert: readonly DraftAnnotation[]; readonly remove: readonly number[] }): Promise<unknown>
}
export const createHostDraftAnnotations = (ctx: Context, sessionId: string): DraftAnnotationPersistence => {
  const api = createApiClient(ctx, draftAnnotationsApi, '@dshfiles/rich-composer')
  return {
    load: async () => (await api.list({ sessionId })).annotations,
    patch: input => api.patch({ sessionId, ...input }),
  }
}

/** One quoted passage of the conversation the user attached to the draft, with an optional comment. */
export interface DraftAnnotation {
  readonly id: number
  readonly text: string
  readonly comment: string
  /** Where the passage came from, as its quoting surface named it; empty when unknown. */
  readonly source: string
}

/** The draft's annotations: shown as one pill above the editor and sent ahead of the message text. */
export class DraftAnnotations {
  readonly state: SnapshotStore<readonly DraftAnnotation[]> = createSnapshotStore<readonly DraftAnnotation[]>([], { flush: 'sync' })
  readonly saveError = createSnapshotStore<AnnotationSaveReason | null>(null, { flush: 'sync' })
  private pending: { upsert: readonly DraftAnnotation[]; remove: readonly number[] }[] = []
  private loaded = false
  private saving = false

  constructor(private readonly persistence?: DraftAnnotationPersistence) {
    if (persistence !== undefined) void this.sync()
  }

  retry = (): void => { void this.sync() }

  private async sync(): Promise<void> {
    if (this.persistence === undefined || this.saving) return
    this.saving = true
    this.saveError.set(null)
    try {
      if (!this.loaded) {
        const stored = new Map((await this.persistence.load()).map(item => [item.id, item]))
        for (const patch of this.pending) {
          for (const id of patch.remove) stored.delete(id)
          for (const item of patch.upsert) stored.set(item.id, item)
        }
        this.state.set([...stored.values()])
        this.loaded = true
      }
      while (this.pending.length > 0) {
        const patch = this.pending[0]!
        await this.persistence.patch(patch)
        this.pending.shift()
      }
    } catch (error) {
      // Only a bounded recovery category is retained, never raw errors, secrets or stack traces.
      this.saveError.set(annotationSaveReason(error))
    } finally { this.saving = false }
  }

  private update(next: readonly DraftAnnotation[]): void {
    const previous = this.snapshot()
    this.state.set(next)
    if (this.persistence === undefined) return
    this.pending.push({
      upsert: next.filter(item => previous.find(old => old.id === item.id) !== item),
      remove: previous.filter(item => !next.some(current => current.id === item.id)).map(item => item.id),
    })
    if (this.saveError.getSnapshot() !== null) {
      // A rejected capacity/size write must not block the removal or shorter comment that fixes it.
      const upsert = new Map<number, DraftAnnotation>()
      const remove = new Set<number>()
      for (const patch of this.pending) {
        for (const id of patch.remove) { upsert.delete(id); remove.add(id) }
        for (const item of patch.upsert) { remove.delete(item.id); upsert.set(item.id, item) }
      }
      this.pending = [{ upsert: [...upsert.values()], remove: [...remove] }]
    }
    void this.sync()
  }

  subscribe = (listener: () => void): (() => void) => this.state.subscribe(listener)

  snapshot = (): readonly DraftAnnotation[] => this.state.getSnapshot()

  add = (input: { readonly text: string; readonly source: string; readonly comment?: string }): void => {
    const text = input.text.trim()
    if (text === '') return
    // Safe integer identities survive refresh and do not collide across browser instances.
    const bytes = crypto.getRandomValues(new Uint32Array(2))
    const id = ((bytes[0]! & 0x1fffff) * 0x100000000 + bytes[1]!) || 1
    this.update([...this.state.getSnapshot(), { id, text, comment: input.comment?.trim() ?? '', source: input.source }])
  }

  setComment = (input: { readonly id: number; readonly comment: string }): void => {
    this.update(this.state.getSnapshot().map(annotation => (annotation.id === input.id ? { ...annotation, comment: input.comment.trim() } : annotation)))
  }

  remove = (id: number): void => {
    this.update(this.state.getSnapshot().filter(annotation => annotation.id !== id))
  }

  clear = (): void => {
    this.update([])
  }

  /** Empties the list for a send and returns what it held. */
  take = (): readonly DraftAnnotation[] => {
    const taken = this.state.getSnapshot()
    if (taken.length > 0) this.update([])
    return taken
  }

  /** Puts back the annotations of a failed send ahead of any added since. */
  restore = (annotations: readonly DraftAnnotation[]): void => {
    if (annotations.length > 0) this.update([...annotations, ...this.state.getSnapshot()])
  }

  /** The message the model reads: each quoted passage with its comment, then the user's text. */
  static compose = (input: { readonly annotations: readonly DraftAnnotation[]; readonly text: string }): string => {
    if (input.annotations.length === 0) return input.text
    const blocks = input.annotations.map((annotation, index) => {
      const quote = annotation.text
        .split('\n')
        .map(line => `> ${line}`)
        .join('\n')
      const header = `Annotation ${String(index + 1)} on your previous reply:`
      return annotation.comment === '' ? `${header}\n${quote}` : `${header}\n${quote}\n\nComment: ${annotation.comment}`
    })
    return [...blocks, input.text].filter(part => part !== '').join('\n\n')
  }
}
