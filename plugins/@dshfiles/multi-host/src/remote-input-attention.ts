import { createHash, randomInt } from 'node:crypto'
import { attentionApi, remoteInputSource, type AttentionDraft } from '@dshfiles/activity-timeline/attention-api'
import { DshxPlugin, HostContext, HostEvents, hostServiceChanges } from '@dshfiles/dshx/effect'
import { HostApis } from '@dshfiles/dshx/effect/services'
import { Effect, FiberMap, Layer, Option, Ref, Schedule, Stream } from 'effect'
import { HostDirectory } from './host-directory.js'
import { ownerInputRoute } from './owner-input-feed.js'
import type { OwnerInputRow } from './owner-input-observer.js'
import { RuntimePool } from './runtime-pool.js'

/** No request text, reason, choice, operation arguments, or approval capability goes to Inbox. */
const drafts = (runtimeId: string, rows: readonly OwnerInputRow[]): AttentionDraft[] =>
  rows.flatMap(row =>
    row.kinds.map((kind): AttentionDraft => ({
      dedupeKey: `${kind}:${createHash('sha256').update(row.sessionId).digest('hex')}`,
      subject: { kind: 'remote-session', runtimeId, id: row.sessionId },
      reason: kind === 'approval' ? 'Approval needed' : 'Input needed',
      severity: 'blocking',
      verbs: ['Open'],
    })),
  )

const ownerFeed = Layer.effectDiscard(
  Effect.gen(function* () {
    const { ctx } = yield* HostContext
    const gateways = yield* hostServiceChanges('typertGateway')
    const connections = yield* hostServiceChanges('connection')
    const dependencies = Stream.merge(
      gateways.pipe(Stream.map(gateway => ({ kind: 'gateway' as const, gateway }))),
      connections.pipe(Stream.map(connection => ({ kind: 'connection' as const, connection }))),
    ).pipe(
      Stream.scan(
        () => ({ gateway: Option.none<typeof ctx.typertGateway>(), connection: Option.none<typeof ctx.connection>() }),
        (current, update) => (update.kind === 'gateway' ? { ...current, gateway: update.gateway } : { ...current, connection: update.connection }),
      ),
    )
    yield* DshxPlugin.worker(
      dependencies.pipe(
        Stream.switchMap(({ gateway, connection }) => {
          if (Option.isNone(gateway) || Option.isNone(connection)) return Stream.empty
          const { value: target } = gateway
          const { value: server } = connection
          return Stream.fromEffect(
            Effect.scoped(
              Effect.gen(function* () {
                const feed = yield* Effect.acquireRelease(
                  Effect.sync(() => ownerInputRoute(ctx, target)),
                  value => Effect.sync(value.close),
                )
                yield* Effect.acquireRelease(
                  Effect.sync(() => server.fetch.register(feed.route)),
                  remove => Effect.promise(remove),
                )
                yield* Effect.never
              }),
            ),
          )
        }),
        Stream.runDrain,
      ),
    )
  }),
)

const managerFeed = Layer.effectDiscard(
  Effect.gen(function* () {
    const pool = yield* RuntimePool
    const directory = yield* HostDirectory
    const apis = yield* HostApis
    const inbox = apis.client(attentionApi)
    const fibers = yield* FiberMap.make<string>()
    const watching = yield* Ref.make<ReadonlySet<string>>(new Set())

    const watch = (runtimeId: string) => {
      const source = remoteInputSource(runtimeId)
      const update = (rows: readonly OwnerInputRow[] | undefined) =>
        inbox.reconcile({
          source,
          items: rows === undefined ? [] : drafts(runtimeId, rows),
          ...(rows === undefined && { unavailable: true as const }),
        })
      // No detached timeout: the in-process write must finish before a successor can publish for this source.
      const withdraw = update(undefined).pipe(Effect.ignore)
      const once = Effect.scoped(
        Effect.gen(function* () {
          const { gateway } = yield* pool.acquire(runtimeId)
          if (gateway.inputStatus === undefined) return
          yield* Stream.runForEach(gateway.inputStatus, frame => {
            if (frame.type === 'heartbeat') return Effect.void
            // Register each snapshot fully before a disconnect or replacement can withdraw it.
            return update(frame.type === 'snapshot' ? frame.rows : undefined).pipe(Effect.asVoid, Effect.uninterruptible)
          }).pipe(Effect.raceFirst(gateway.closed))
        }),
      ).pipe(
        // This finishes before the next generation starts. A losing connection never withdraws a newer snapshot.
        Effect.ensuring(withdraw),
        Effect.ignore,
      )
      return once.pipe(Effect.repeat(Schedule.spaced(`${20 + randomInt(10)} seconds`)))
    }

    const reconcile = Effect.gen(function* () {
      const current = yield* Ref.get(watching)
      const served = yield* apis.isServed(attentionApi)
      const hosts = served ? yield* directory.listHosts : []
      const visible = new Set(hosts.filter(host => !host.hidden).map(host => host.id))
      const runtimeIds = served ? (yield* directory.listRuntimes()).filter(runtime => visible.has(runtime.hostId)).map(runtime => runtime.id) : []
      const next = new Set(runtimeIds)
      // Remove and await scope finalization before allowing a new generation for the same runtime.
      for (const id of current) if (!next.has(id)) yield* FiberMap.remove(fibers, id)
      for (const id of next) if (!current.has(id)) yield* FiberMap.run(fibers, id, watch(id))
      yield* Ref.set(watching, next)
    }).pipe(Effect.ignore)

    yield* DshxPlugin.worker(
      Stream.mergeAll([Stream.succeed(undefined), directory.changes, Stream.as(HostEvents.stream('dshfiles/attention/ready'), undefined)], {
        concurrency: 3,
      }).pipe(Stream.runForEach(() => reconcile)),
    )
  }).pipe(Effect.provide(HostApis.layer)),
)

export const remoteInputAttention = Layer.merge(ownerFeed, managerFeed)
