import { defineApi, method } from '@dshfiles/dshx/api'
import { Schema } from 'effect'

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
