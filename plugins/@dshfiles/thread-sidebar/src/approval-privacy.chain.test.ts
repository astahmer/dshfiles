/**
 * The whole path of an approval canary through activity-timeline's real Inbox: reconcile, the stored files, attention_list
 * (Needs you and Closed) and the web push payload (PR #271 review). It imports activity-timeline's Host sources by path,
 * which thread-sidebar's own program cannot hold (they live outside its rootDir), so tsconfig leaves `*.chain.test.ts`
 * to vitest; activity-timeline's typecheck still covers those sources.
 */
import { Context as CordisContext } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomainPlugin from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { HostContext } from '@dshfiles/dshx/effect'
import { StorageDomain } from '@dshfiles/dshx/effect/storage-domain'
import { NodeServices } from '@effect/platform-node'
import { describe, expect, it } from '@effect/vitest'
import { Effect, FileSystem, Layer, Path } from 'effect'
// The Inbox owner's real store, list and push payload: the canary must not reach any of them.
import { attentionHandlers } from '../../activity-timeline/src/attention-host.js'
import { AttentionInbox } from '../../activity-timeline/src/attention-store.js'
import { temporaryStatePath, timelineLayer } from '../../activity-timeline/src/test-support.js'
import { WebPushSend } from '../../activity-timeline/src/web-push-send.js'
import { APPROVAL_SOURCE, FinishedTurnAttention } from './inbox-provider.js'
import { EMPTY_PENDING_APPROVALS, PendingApprovalsModel } from './pending-approvals.js'
import type { SessionEvent } from './session-events.js'

/** A synthetic secret: it stands for a token or a private path an agent's call can name. */
const CANARY = 'canary-7f3e2a91'

interface FoldedEventData {
  readonly callId?: string
  readonly name?: string
  readonly arguments?: string
  readonly id?: string
  readonly toolName?: string
  readonly reason?: string
}

const at = (type: string, data: FoldedEventData, seq: number): SessionEvent => ({
  sessionId: 'thread-a',
  origin: undefined,
  parentSessionId: undefined,
  // SAFETY: the fold reads `type`, `time` and the decoded `data` of each event; this builds that exact shape.
  event: { type, seq, time: 1_000 + seq, data } as SessionEvent['event'],
})

/** Two asks: a command carrying a token, and a write to a private path; each with a description and a reason naming it. */
const asks = [
  at(
    'tool/call',
    {
      callId: 'call-1',
      name: 'bash',
      arguments: JSON.stringify({ command: `curl -H "Authorization: Bearer ${CANARY}" https://example.test`, description: `Upload with ${CANARY}` }),
    },
    1,
  ),
  at('approval/asked', { id: 'ask-1', toolName: 'bash', callId: 'call-1', reason: `network access for ${CANARY}` }, 2),
  at('tool/call', { callId: 'call-2', name: 'write', arguments: JSON.stringify({ file_path: `/home/user/.ssh/${CANARY}` }) }, 3),
  at('approval/asked', { id: 'ask-2', toolName: 'write', callId: 'call-2' }, 4),
]

const provider = { caller: { kind: 'plugin', packageId: '@dshfiles/thread-sidebar' }, peer: undefined } as const

/** Every file under `directory`, as text. */
const filesUnder = (directory: string): Effect.Effect<readonly string[], unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(directory, { recursive: true })
    const texts = yield* Effect.forEach(names, name =>
      Effect.gen(function* () {
        const file = path.join(directory, name)
        return (yield* fs.stat(file)).type === 'File' ? [yield* fs.readFileString(file)] : []
      }),
    )
    return texts.flat()
  })

describe('a pending approval in the generic Inbox', () => {
  it.effect('keeps the command, path, description and reason out of the stored item, attention_list and push', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'approval-privacy-' })
      const statePath = yield* temporaryStatePath
      const ctx = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const context = new CordisContext()
          await context.plugin(Storage)
          await context.plugin(StorageJson, { root })
          await context.plugin(StorageDomainPlugin, { backend: 'json' })
          return context
        }),
        context => Effect.promise(() => context.fiber.dispose()),
      )
      const layer = Layer.mergeAll(AttentionInbox.layer.pipe(Layer.provide(StorageDomain.layer)), timelineLayer({ statePath })).pipe(
        Layer.provideMerge(Layer.succeed(HostContext, HostContext.of({ ctx, packageId: '@dshfiles/activity-timeline' }))),
      )

      const drafts = FinishedTurnAttention.approvalDraftsOf(PendingApprovalsModel.listOf(asks.reduce(PendingApprovalsModel.apply, EMPTY_PENDING_APPROVALS)))
      const { open, closed } = yield* Effect.gen(function* () {
        yield* attentionHandlers.reconcile({ source: APPROVAL_SOURCE, items: [...drafts] }, provider)
        const needsYou = yield* attentionHandlers.list({ view: 'needs-you' })
        // Settled: the items move to Closed, which attention_list still returns.
        yield* attentionHandlers.reconcile({ source: APPROVAL_SOURCE, items: [] }, provider)
        return { open: needsYou, closed: yield* attentionHandlers.list({ view: 'closed' }) }
      }).pipe(Effect.provide(layer))

      expect(open.items).toHaveLength(2)
      expect(closed.items).toHaveLength(2)
      expect(JSON.stringify(drafts)).not.toContain(CANARY)
      expect(JSON.stringify(open)).not.toContain(CANARY)
      expect(JSON.stringify(closed)).not.toContain(CANARY)
      expect(JSON.stringify(open.items.map(WebPushSend.payloadOf))).not.toContain(CANARY)
      const stored = yield* filesUnder(root)
      expect(stored.join('\n')).toContain('Approve: bash')
      expect(stored.join('\n')).not.toContain(CANARY)
      expect(drafts.map(draft => draft.reason).toSorted()).toEqual(['Approve: bash', 'Approve: write'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
