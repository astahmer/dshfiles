import { defineApi, isApiError, method } from '@dshfiles/dshx/api'
import { Schema } from 'effect'

export const AnnotationSaveReason = Schema.Literals(['capacity', 'size', 'unavailable'])
export type AnnotationSaveReason = typeof AnnotationSaveReason.Type

/** Only bounded recovery categories cross the boundary; never storage errors, paths or stack traces. */
export class DraftAnnotationSaveFailure extends Schema.TaggedError<DraftAnnotationSaveFailure>()(
  'DraftAnnotationSaveFailure', { reason: AnnotationSaveReason }, { dshxWireCode: 'draft-annotation-save-failure' },
) {
  override get message(): string { return annotationSaveRecovery[this.reason] }
}
export const annotationSaveRecovery: Readonly<Record<AnnotationSaveReason, string>> = {
  capacity: 'Annotations not saved: the 200-note limit is reached. Remove some annotations, then retry.',
  size: 'Annotations not saved: this draft is too large. Shorten comments or remove annotations, then retry.',
  unavailable: 'Annotations not saved: retry when the Host is available. If it persists, check the Host update and storage-domain row.',
}
export const annotationSaveReason = (error: unknown): AnnotationSaveReason => {
  if (error instanceof DraftAnnotationSaveFailure) return error.reason
  const details = isApiError(error) ? error.remoteDetails : undefined
  if (details?.reason === 'capacity' || details?.reason === 'size') return details.reason
  return 'unavailable'
}

export const DraftAnnotationSchema = Schema.Struct({
  id: Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0)),
  text: Schema.String.check(Schema.isMaxLength(20_000)),
  comment: Schema.String.check(Schema.isMaxLength(5_000)),
  source: Schema.String.check(Schema.isMaxLength(2_000)),
})
const sessionId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))
export const draftAnnotationsApi = defineApi({
  id: 'draft-annotations', version: 1, owner: '@dshfiles/rich-composer',
  methods: {
    list: method({
      input: Schema.Struct({ sessionId }),
      output: Schema.Struct({ annotations: Schema.Array(DraftAnnotationSchema) }),
      description: 'Read the pending annotations owned by this thread.', readOnly: true,
    }),
    patch: method({
      input: Schema.Struct({ sessionId, upsert: Schema.Array(DraftAnnotationSchema), remove: Schema.Array(Schema.Number) }),
      output: Schema.Struct({ saved: Schema.Boolean }),
      description: 'Persist changes to a thread’s pending annotations without deleting unrelated annotations.',
    }),
  },
})
