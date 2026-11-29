import type { Context } from '@deepseek-ai/cordis'
import { pluginStorage } from '@dshfiles/dshx/host'
import { HostContext } from '@dshfiles/dshx/effect'
import { Effect, Schema } from 'effect'
import { DraftAnnotationSchema } from './draft-annotations-api.ts'
import type { DraftAnnotation } from './native/input/draft-annotations.ts'

const storedSchema = Schema.Array(DraftAnnotationSchema)
const keyOf = (sessionId: string): string => `draft-annotations/v1/${sessionId}`
export const readDraftAnnotations = async (ctx: Context, sessionId: string): Promise<readonly DraftAnnotation[]> => {
  const stored = await pluginStorage(ctx, '@dshfiles/rich-composer').get(keyOf(sessionId))
  return stored === undefined ? [] : Schema.decodeUnknownSync(storedSchema)(stored.value)
}
// Only active writes are retained. A second browser cannot race a read/modify/write for the same thread.
const writes = new WeakMap<Context, Map<string, Promise<void>>>()
export const patchDraftAnnotations = async (ctx: Context, input: {
  readonly sessionId: string; readonly upsert: readonly DraftAnnotation[]; readonly remove: readonly number[]
}): Promise<void> => {
  let sessions = writes.get(ctx)
  if (sessions === undefined) { sessions = new Map(); writes.set(ctx, sessions) }
  const previous = sessions.get(input.sessionId) ?? Promise.resolve()
  const write = previous.catch(() => undefined).then(async () => {
    const annotations = new Map((await readDraftAnnotations(ctx, input.sessionId)).map(item => [item.id, item]))
    for (const id of input.remove) annotations.delete(id)
    for (const item of input.upsert) annotations.set(item.id, item)
    if (annotations.size > 200) throw new Error('Too many pending annotations; remove some before adding more.')
    const storage = pluginStorage(ctx, '@dshfiles/rich-composer')
    if (annotations.size === 0) await storage.delete(keyOf(input.sessionId))
    else await storage.set(keyOf(input.sessionId), [...annotations.values()])
  })
  sessions.set(input.sessionId, write)
  try { await write } finally { if (sessions.get(input.sessionId) === write) sessions.delete(input.sessionId) }
}
export const draftAnnotationHandlers = {
  list: (input: { readonly sessionId: string }) => Effect.gen(function* () {
    const host = yield* HostContext
    const annotations = yield* Effect.promise(() => readDraftAnnotations(host.ctx, input.sessionId))
    return { annotations }
  }),
  patch: (input: { readonly sessionId: string; readonly upsert: readonly DraftAnnotation[]; readonly remove: readonly number[] }) => Effect.gen(function* () {
    const host = yield* HostContext
    yield* Effect.promise(() => patchDraftAnnotations(host.ctx, input))
    return { saved: true }
  }),
}
