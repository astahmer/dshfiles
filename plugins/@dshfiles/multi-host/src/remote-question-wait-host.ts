import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-typert-registry'
import { HostContext } from '@dshfiles/dshx/effect'
import { Effect, Layer, Stream } from 'effect'
import { questionWaitRemote, questionWaitService, type QuestionWaitAddress, type QuestionWaitFrame } from './question-wait-remote.js'
import { RemoteInteractions } from './remote-interactions.js'
import { SessionOwners } from './session-owners.js'
import { RemoteThreads } from './remote-threads.js'

interface WaitConfig {
  readonly open: (address: QuestionWaitAddress) => Stream.Stream<QuestionWaitFrame>
  readonly lifetime: AbortSignal
}

class RemoteQuestionWaitService extends TypertRemoteService {
  constructor(
    ctx: Context,
    private readonly config: WaitConfig,
  ) {
    super(ctx, questionWaitService)
  }

  attach(address: QuestionWaitAddress, signal: AbortSignal): AsyncIterable<QuestionWaitFrame> {
    const peer = this.ctx.invocation?.peer
    if (peer?.principal.kind !== 'owner' || peer.interactions !== 'answer') return Stream.toAsyncIterable(Stream.empty)
    const lifetime = AbortSignal.any([this.config.lifetime, signal, peer.signal])
    return Stream.toAsyncIterable(
      this.config.open(address).pipe(
        Stream.interruptWhen(
          Effect.callback<void>(resume => {
            if (lifetime.aborted) return resume(Effect.void)
            const abort = () => resume(Effect.void)
            lifetime.addEventListener('abort', abort, { once: true })
            return Effect.sync(() => lifetime.removeEventListener('abort', abort))
          }),
        ),
      ),
    )
  }
}

export const RemoteQuestionWaitHost = Layer.effectDiscard(
  Effect.gen(function* () {
    const { ctx } = yield* HostContext
    const registry = ctx.get('typert')
    if (registry === undefined) return
    const interactions = yield* RemoteInteractions
    const owners = yield* SessionOwners
    const threads = yield* RemoteThreads
    const lifetime = new AbortController()
    const open = (address: QuestionWaitAddress) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const ownership = yield* owners.authorize({ sessionId: address.sessionId, runtimeId: address.runtimeId, recordedSessions: yield* threads.list })
          return ownership.ok ? interactions.attachQuestionWait(address).pipe(Stream.catch(() => Stream.empty)) : Stream.empty
        }),
      )
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        ctx.plugin({
          apply: (scope: Context) => {
            scope.effect(
              () =>
                registry.register({
                  package: questionWaitRemote.package,
                  face: 'host',
                  schemas: [],
                  model: { services: [], events: [], objects: [] },
                  invocations: questionWaitRemote.descriptors,
                }),
              'multi-host: question wait Remote',
            )
            scope.plugin(RemoteQuestionWaitService, { open, lifetime: lifetime.signal })
          },
        }),
      ),
      fiber =>
        Effect.promise(() => {
          lifetime.abort()
          return fiber.dispose()
        }),
    )
  }),
)
