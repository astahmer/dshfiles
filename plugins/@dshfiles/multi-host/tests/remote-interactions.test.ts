import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context as CordisContext } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { LlmRuntime, MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import { describe, expect, it } from '@effect/vitest'
import { HostContext, tracerLayer } from '@dshfiles/dshx/effect'
import { createTestHost } from '@dshfiles/dshx/testing'
import { registerTimedAskUser } from '../../tool-ask-user/src/native/timed.ts'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { type Cause, Effect, Fiber, Layer, Queue, Ref, Schedule, type Scope, Stream } from 'effect'
import type { JsonValue } from '../src/api.js'
import { Connectors } from '../src/connectors/connectors.js'
import type { Gateway, RemoteEventOutcome } from '../src/connectors/gateway.js'
import { RemoteRequestFailed } from '../src/errors.js'
import { HostDirectory } from '../src/host-directory.js'
import { interactionGone, nextReconnectMillis, RemoteInteractions } from '../src/remote-interactions.js'
import { RemoteQuestionWaitHost } from '../src/remote-question-wait-host.js'
import { SessionOwners } from '../src/session-owners.js'
import { RemoteThreads } from '../src/remote-threads.js'
import { RuntimePool } from '../src/runtime-pool.js'
import { dataLayer } from './fixtures/data-runtime.js'

const runtimeId = '10000000-0000-4000-8000-000000000002' as const

/** One frame of the owner's event stream, as JSON. */
interface OwnerFrame {
  readonly type: string
  readonly [field: string]: JsonValue
}

interface FakeRuntime {
  /** The frames of the event stream currently open; a new connection reads from a new queue. */
  readonly send: (frame: OwnerFrame) => Effect.Effect<void>
  readonly dropStream: Effect.Effect<void>
  readonly results: Ref.Ref<readonly { readonly clientId: string; readonly eventId: string; readonly outcome: RemoteEventOutcome }[]>
  readonly claims: Ref.Ref<readonly unknown[]>
  readonly claimClosed: Ref.Ref<number>
  readonly controlFrames: Queue.Queue<unknown, Cause.Done>
  readonly streams: Ref.Ref<number>
  readonly failAnswer: Ref.Ref<boolean>
  readonly layer: Layer.Layer<Connectors>
}

const fakeRuntime = (nativeClaim?: Gateway['stream']) =>
  Effect.gen(function* () {
    const current = yield* Ref.make<Queue.Queue<unknown, Cause.Done> | undefined>(undefined)
    const streams = yield* Ref.make(0)
    const results = yield* Ref.make<FakeRuntime['results'] extends Ref.Ref<infer A> ? A : never>([])
    const claims = yield* Ref.make<readonly unknown[]>([])
    const claimClosed = yield* Ref.make(0)
    const controlFrames = yield* Queue.unbounded<unknown, Cause.Done>()
    const failAnswer = yield* Ref.make(false)

    const events = Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<unknown, Cause.Done>()
        yield* Ref.set(current, queue)
        const generation = yield* Ref.updateAndGet(streams, count => count + 1)
        yield* Queue.offer(queue, { type: 'ready', clientId: `client-${String(generation)}`, host: { home: '/home/remote' } })
        return Stream.fromQueue(queue)
      }),
    )

    const gateway: Gateway = {
      origin: 'http://127.0.0.1:1',
      launchUrl: 'http://127.0.0.1:1/?token=test-token-12345678',
      closed: Effect.never,
      run: () => Effect.void,
      api: method =>
        method === 'identity'
          ? Effect.succeed({
              protocolVersion: 1,
              runtimeId,
              profile: 'interactions-test',
              homeLeaf: 'dsh-home',
              dshVersion: '0.2.1-rc.2',
              capabilities: ['workspace', 'session', 'agent'],
            })
          : Effect.void,
      pluginApi: () => () => Effect.void,
      follow: () => Effect.succeed([]),
      stream: request =>
        request.endpoint === 'session/control'
          ? Stream.fromQueue(controlFrames)
          : Stream.unwrap(
              Effect.as(
                Ref.update(claims, seen => [...seen, request]),
                (nativeClaim?.(request) ?? Stream.concat(Stream.make({ remainingMs: 60_000 }), Stream.never)).pipe(
                  Stream.ensuring(Ref.update(claimClosed, closed => closed + 1)),
                ),
              ),
            ),
      events,
      answerEvent: input =>
        Effect.gen(function* () {
          if (yield* Ref.get(failAnswer)) return yield* new RemoteRequestFailed({ code: 'gateway/interactions-forbidden', detail: 'refused by the owner' })
          yield* Ref.update(results, seen => [...seen, input])
        }),
    }

    return {
      send: frame => Effect.flatMap(Ref.get(current), queue => (queue === undefined ? Effect.die('no open stream') : Effect.asVoid(Queue.offer(queue, frame)))),
      dropStream: Effect.flatMap(Ref.get(current), queue => (queue === undefined ? Effect.void : Effect.asVoid(Queue.end(queue)))),
      results,
      claims,
      claimClosed,
      controlFrames,
      streams,
      failAnswer,
      layer: Layer.succeed(Connectors, Connectors.of({ connect: () => Effect.succeed(gateway) })),
    } satisfies FakeRuntime
  })

const registered = Layer.effectDiscard(
  Effect.gen(function* () {
    const directory = yield* HostDirectory
    yield* directory.upsertHost({
      schemaVersion: 2,
      id: 'local',
      name: 'Local',
      connector: { kind: 'local' },
      hidden: false,
      createdAt: '2026-10-05T00:00:00.000Z',
    })
    yield* directory.upsertRuntime({
      schemaVersion: 2,
      id: runtimeId,
      hostId: 'local',
      name: 'remote host',
      locator: { kind: 'local', launchUrl: 'http://127.0.0.1:1/?token=pool-token-123456' },
      identity: {
        protocolVersion: 1,
        runtimeId,
        profile: 'interactions-test',
        homeLeaf: 'dsh-home',
        dshVersion: '0.2.1-rc.2',
        capabilities: ['workspace', 'session', 'agent'],
      },
      createdAt: '2026-10-05T00:00:00.000Z',
    })
  }),
)

const servicesFor = (runtime: FakeRuntime) =>
  RemoteInteractions.layer.pipe(
    Layer.provideMerge(RuntimePool.layer),
    Layer.provideMerge(registered),
    Layer.provide(runtime.layer),
    Layer.provideMerge(dataLayer({ DSH_HOME: mkdtempSync(join(tmpdir(), 'multi-host-interactions-')) })),
  )

const question = (eventId: string, wait?: { readonly callId: string; readonly timed: boolean }) => ({
  type: 'waterfall',
  event: 'user-questions/request',
  eventId,
  agentId: 'session-remote',
  request: { questions: [{ id: 'q1', question: 'Ship it?', options: [{ label: 'Yes' }] }], ...(wait !== undefined && { wait }) },
})

const approval = (eventId: string) => ({
  type: 'waterfall',
  event: 'approval/request',
  eventId,
  agentId: 'session-remote',
  request: { toolName: 'bash', callId: 'call-1', reason: 'needs the network' },
})

/** Wait for the bridge fiber to reach a state, without a fixed sleep. */
const eventually = <A>(read: Effect.Effect<A>, done: (value: A) => boolean, times = 400) =>
  read.pipe(
    Effect.flatMap(value => (done(value) ? Effect.succeed(value) : Effect.fail('pending' as const))),
    Effect.retry({ times, schedule: Schedule.spaced('5 millis') }),
    Effect.orDie,
  )

const settled = (test: (runtime: FakeRuntime) => Effect.Effect<void, unknown, RemoteInteractions | Scope.Scope>) =>
  Effect.gen(function* () {
    const runtime = yield* fakeRuntime()
    yield* test(runtime).pipe(Effect.provide(servicesFor(runtime)), Effect.scoped)
  })

describe('RemoteInteractions', () => {
  it.live('holds a question and an approval the owner delivered, and answers each on that client', () =>
    settled(runtime =>
      Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send(question('event-1'))
        yield* runtime.send(approval('event-2'))
        const rows = yield* eventually(interactions.list, held => held.length === 2)
        expect(rows.map(row => row.request.kind)).toEqual(['question', 'approval'])
        expect(rows[0]).toMatchObject({ id: 'event-1', runtimeId, sessionId: 'session-remote' })

        const first = rows[0]
        if (first === undefined) throw new Error('expected a held question')
        yield* interactions.settle({ interaction: first, outcome: { kind: 'result', value: { answers: [{ id: 'q1', selected: ['Yes'] }] } } })
        expect(yield* Ref.get(runtime.results)).toEqual([
          { clientId: 'client-1', eventId: 'event-1', outcome: { kind: 'result', value: { answers: [{ id: 'q1', selected: ['Yes'] }] } } },
        ])
        expect((yield* interactions.list).map(row => row.id)).toEqual(['event-2'])
      }),
    ),
  )

  it.live('records one span per answer, naming no question text', () =>
    settled(runtime =>
      Effect.gen(function* () {
        using recorder = recordSpans()
        const interactions = yield* RemoteInteractions
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send(approval('event-1'))
        const [held] = yield* eventually(interactions.list, rows => rows.length === 1)
        if (held === undefined) throw new Error('expected a held approval')
        yield* interactions.settle({ interaction: held, outcome: { kind: 'result', value: 'allowed-once' } })
        const span = recorder.span('multi-host remote interaction settle')
        expect(span.status.code).not.toBe('error')
        expect(JSON.stringify(span.attributes)).not.toContain('needs the network')
      }).pipe(Effect.provide(tracerLayer)),
    ),
  )

  it.live('drops a request the owner withdrew, so a late answer is refused here', () =>
    settled(runtime =>
      Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send(approval('event-1'))
        const [held] = yield* eventually(interactions.list, rows => rows.length === 1)
        yield* runtime.send({ type: 'cancel', eventId: 'event-1' })
        yield* eventually(interactions.list, rows => rows.length === 0)
        if (held === undefined) throw new Error('expected a held approval')
        expect(yield* interactions.settle({ interaction: held, outcome: { kind: 'result', value: 'allowed-once' } })).toEqual(interactionGone)
        expect(yield* Ref.get(runtime.results)).toEqual([])
      }),
    ),
  )

  it.live('keeps a request the owner refused the answer for, and reports the owner’s word', () =>
    settled(runtime =>
      Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send(approval('event-1'))
        const [held] = yield* eventually(interactions.list, rows => rows.length === 1)
        if (held === undefined) throw new Error('expected a held approval')
        yield* Ref.set(runtime.failAnswer, true)
        const refused = yield* Effect.flip(interactions.settle({ interaction: held, outcome: { kind: 'result', value: 'allowed-once' } }))
        expect(refused).toBeInstanceOf(RemoteRequestFailed)
        expect((yield* interactions.list).map(row => row.id)).toEqual(['event-1'])
      }),
    ),
  )

  it.live('never claims a native timed wait just to observe the outstanding delivery', () =>
    settled(runtime =>
      Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* interactions.watch([runtimeId])
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send(question('event-1', { callId: 'call-1', timed: true }))
        yield* runtime.send(approval('event-2'))
        const rows = yield* eventually(interactions.list, held => held.some(row => row.id === 'event-2'))
        expect(yield* Ref.get(runtime.claims)).toEqual([])
        expect(rows.map(row => row.id)).toEqual(['event-1', 'event-2'])
      }),
    ),
  )

  it.live('passes an actual registered timed tool through the passive bridge and the public browser claim gateway', () =>
    Effect.gen(function* () {
      const owner = yield* Effect.acquireRelease(Effect.promise(createTestHost), host => Effect.promise(() => host.dispose()))
      const manager = yield* Effect.acquireRelease(
        Effect.sync(() => new CordisContext()),
        ctx => Effect.promise(() => ctx.fiber.dispose()),
      )
      const agent = yield* Effect.promise(async () => {
        await owner.ctx.plugin(SessionStore)
        await owner.ctx.plugin(SessionProjectionRegistry)
        await owner.ctx.plugin(LlmRuntime)
        await owner.ctx.plugin(AgentRegistry)
        await owner.ctx.plugin(AgentLoop)
        await owner.ctx.plugin(UserQuestionService)
        registerTimedAskUser(owner.ctx, 1)
        const handle = await owner.ctx.agents.create({ sessionId: SessionId('session-remote') })
        await manager.plugin(TypertRegistry)
        await manager.plugin(RemoteAccess)
        await manager.plugin(TypertGateway, {})
        return handle.agent
      }).pipe(Effect.timeoutOrElse({ duration: '1 second', orElse: () => Effect.die('inert Host setup did not finish') }))
      const layer = Layer.succeed(HostContext, HostContext.of({ ctx: manager, packageId: '@dshfiles/multi-host' }))
      const runtime = yield* fakeRuntime(request =>
        Stream.callback(queue =>
          Effect.promise(async signal => {
            const callId = request.args !== null && typeof request.args === 'object' && 'callId' in request.args ? request.args.callId : undefined
            if (typeof callId !== 'string') throw new Error('Expected native call identity')
            for await (const frame of owner.ctx.userQuestions.attachWait(agent, ToolCallId(callId), signal)) Queue.offerUnsafe(queue, frame)
            await Effect.runPromise(Queue.end(queue))
          }),
        ),
      )
      const services = RemoteQuestionWaitHost.pipe(Layer.provideMerge(servicesFor(runtime)), Layer.provideMerge(SessionOwners.layer), Layer.provide(layer))
      yield* Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* (yield* RemoteThreads).record({ sessionId: 'session-remote', runtimeId, cwd: '/fixture', title: '', createdAt: '2026-10-05T00:00:00.000Z' })
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        let sequence = 0
        owner.ctx.on('user-questions/request', request => {
          const wait = request.wait
          if (wait === undefined || wait.timed !== true) throw new Error('Expected real timed wait')
          const eventId = `native-${String(++sequence)}`
          return Effect.runPromise(runtime.send(question(eventId, { callId: wait.callId, timed: true }))).then(
            () =>
              new Promise((_resolve, reject) => {
                request.signal?.addEventListener(
                  'abort',
                  () => {
                    void Effect.runPromise(runtime.send({ type: 'cancel', eventId }))
                    reject(request.signal?.reason)
                  },
                  { once: true },
                )
              }),
          )
        })
        const runTool = () =>
          Effect.promise(signal =>
            owner.runTool({ name: 'ask_user_question', arguments: { questions: [{ id: 'q1', question: 'Fixture?' }], timeout: 1 }, agent, signal }),
          )
        agent.session.append('request/header', {
          reason: 'initial',
          header: {
            config: { provider: 'fixture', model: 'fixture' },
            tools: [{ name: 'ask_user_question', description: 'Fixture tool', parameters: { type: 'object', properties: { timeout: { type: 'integer' } } } }],
          },
        })
        const unattended = yield* Effect.forkScoped(runTool())
        const unattendedRows = yield* eventually(interactions.list, rows => rows.some(row => row.id === 'native-1'), 150)
        const first = unattendedRows.find(row => row.id === 'native-1')
        if (first?.request.kind !== 'question' || first.request.callId === undefined) throw new Error('Expected native call ID')
        const firstCallId = ToolCallId(first.request.callId)
        agent.session.append('tool/call', {
          turn: 1,
          step: 1,
          callId: firstCallId,
          name: 'ask_user_question',
          arguments: JSON.stringify({ questions: [{ id: 'q1', question: 'Fixture?' }], timeout: 1 }),
        })
        expect(yield* Ref.get(runtime.claims)).toEqual([])
        const result = yield* Fiber.join(unattended).pipe(
          Effect.timeoutOrElse({ duration: '2 seconds', orElse: () => Effect.die('unattended native wait stuck') }),
        )
        expect(JSON.stringify(result)).toContain('pending')
        agent.session.append(
          'tool/result',
          {
            turn: 1,
            step: 1,
            message: {
              id: MessageId('fixture-result'),
              role: 'tool',
              source: { kind: 'tool', callId: firstCallId },
              toolCallId: firstCallId,
              content: [{ type: 'text', text: JSON.stringify({ pending: true, callId: firstCallId }) }],
            },
          },
          { surfaceOp: 'append' },
        )
        // Exercise the real native continued-answer API without a provider: the late human reply is queued exactly once.
        const answer = { answers: [{ id: 'q1', selected: [], custom: 'Fixture reply' }] }
        expect(owner.ctx.userQuestions.answer(agent, firstCallId, answer)).toBe(true)
        expect(() => owner.ctx.userQuestions.answer(agent, firstCallId, answer)).toThrow(/already queued/u)

        const presented = yield* Effect.forkScoped(runTool())
        const rows = yield* eventually(interactions.list, rows => rows.some(row => row.id === 'native-2'))
        const row = rows.find(row => row.id === 'native-2')
        if (row?.request.kind !== 'question' || row.request.timedDelivery === undefined || row.request.callId === undefined)
          throw new Error('Expected timed delivery')
        const lifetime = new AbortController()
        const idle = { async *[Symbol.asyncIterator]() {} }
        const peer: PeerScope = {
          // SAFETY: the in-process fixture is the issuer of this unique, nonempty peer identity.
          id: 'fixture-browser' as PeerScope['id'],
          ctx: manager,
          principal: { kind: 'owner' },
          signal: lifetime.signal,
          interactions: 'answer',
          dispose: async () => lifetime.abort(),
        }
        const address = { runtimeId, sessionId: row.sessionId, interactionId: row.id, callId: row.request.callId, deliveryId: row.request.timedDelivery }
        const payload = { args: { address } }
        const open = (target: PeerScope) => manager.typertGateway.wireStream.open('dshfilesQuestionWait/attach', payload, idle, target, target.signal)
        const passive = yield* Effect.promise(() => open({ ...peer, interactions: 'none' }))
        expect(yield* Effect.promise(() => passive[Symbol.asyncIterator]().next())).toMatchObject({ done: true })
        const stream = yield* Effect.promise(() => open(peer))
        const iterator = stream[Symbol.asyncIterator]()
        expect(
          yield* Effect.promise(() => iterator.next()).pipe(
            Effect.timeoutOrElse({ duration: '2 seconds', orElse: () => Effect.die('public claim did not open') }),
          ),
        ).toMatchObject({ done: false, value: { remainingMs: expect.any(Number) } })
        const terminal = iterator.next()
        lifetime.abort()
        yield* Effect.promise(() => terminal.catch(() => ({ done: true })))
        expect(
          JSON.stringify(
            yield* Fiber.join(presented).pipe(Effect.timeoutOrElse({ duration: '2 seconds', orElse: () => Effect.die('released native wait stuck') })),
          ),
        ).toContain('pending')
      }).pipe(Effect.provide(services))
    }),
  )

  it.live('claims only the exact timed delivery for each browser and releases each independently', () =>
    settled(runtime =>
      Effect.gen(function* () {
        using recorder = recordSpans()
        const interactions = yield* RemoteInteractions
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send(question('event-1', { callId: 'call-1', timed: true }))
        const [row] = yield* eventually(interactions.list, rows => rows.length === 1)
        if (row?.request.kind !== 'question' || row.request.timedDelivery === undefined) throw new Error('Expected timed delivery')
        const address = { runtimeId, sessionId: row.sessionId, interactionId: row.id, callId: 'call-1', deliveryId: row.request.timedDelivery }
        for (const invalid of [
          { ...address, callId: 'replaced' },
          { ...address, runtimeId: 'wrong-owner' },
          { ...address, sessionId: 'wrong-session' },
        ]) {
          expect(yield* Stream.runCollect(interactions.attachQuestionWait(invalid))).toEqual([])
        }
        const frames = yield* Queue.unbounded<unknown>()
        const open = Stream.runForEach(interactions.attachQuestionWait(address), frame => Queue.offer(frames, frame))
        const first = yield* Effect.forkScoped(open)
        const second = yield* Effect.forkScoped(open)
        expect(yield* Queue.take(frames)).toEqual({ remainingMs: 60_000 })
        expect(yield* Queue.take(frames)).toEqual({ remainingMs: 60_000 })
        expect(yield* Ref.get(runtime.claims)).toEqual(
          Array(2).fill({ endpoint: 'userQuestions/attachWait', args: { agentId: 'session-remote', callId: 'call-1' } }),
        )
        yield* Fiber.interrupt(first)
        expect(yield* Ref.get(runtime.claimClosed)).toBe(1)
        yield* runtime.send({ type: 'cancel', eventId: row.id })
        yield* Fiber.join(second)
        expect(yield* Ref.get(runtime.claimClosed)).toBe(2)
        yield* runtime.send(question(row.id, { callId: 'call-1', timed: true }))
        yield* eventually(interactions.list, rows => rows.some(next => next.id === row.id))
        expect(yield* Stream.runCollect(interactions.attachQuestionWait(address))).toEqual([])
        expect(yield* Ref.get(runtime.claims)).toHaveLength(2)
        expect(JSON.stringify(recorder.span('multi-host remote question wait').attributes)).not.toContain('Ship it?')
      }).pipe(Effect.provide(tracerLayer)),
    ),
  )

  it.live('opens a stream for a runtime a browser asks about, without any thread being followed', () =>
    settled(runtime =>
      Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* interactions.watch([runtimeId])
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send(approval('event-1'))
        yield* eventually(interactions.list, rows => rows.length === 1)
        yield* interactions.watch([runtimeId])
        expect(yield* Ref.get(runtime.streams)).toBe(1)
      }),
    ),
  )

  it('backs off while a runtime keeps failing and starts over after a healthy connection', () => {
    expect(nextReconnectMillis({ previousMillis: 3_000, connectedMillis: 50 })).toBe(6_000)
    expect(nextReconnectMillis({ previousMillis: 48_000, connectedMillis: 50 })).toBe(60_000)
    expect(nextReconnectMillis({ previousMillis: 60_000, connectedMillis: 50 })).toBe(60_000)
    expect(nextReconnectMillis({ previousMillis: 60_000, connectedMillis: 30_000 })).toBe(3_000)
  })

  it.live('hands on the projection values its follow stream does not carry, and leaves the baseline to that snapshot', () =>
    settled(runtime =>
      Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        const received = yield* Queue.unbounded<unknown>()
        yield* Effect.forkScoped(Stream.runForEach(interactions.projections, update => Queue.offer(received, update)))
        yield* Effect.sleep('20 millis')
        yield* Queue.offer(runtime.controlFrames, { type: 'baseline', value: { projections: {} } })
        yield* Queue.offer(runtime.controlFrames, {
          type: 'projection',
          sessionId: 'session-remote',
          seq: 7,
          changes: [
            { key: 'userQuestions', val: { active: [] } },
            { key: 'title', val: 'remote thread' },
          ],
        })
        expect(yield* Queue.take(received)).toEqual({ sessionId: 'session-remote', key: 'userQuestions', value: { active: [] }, seq: 7 })
        expect(yield* Queue.take(received)).toEqual({ sessionId: 'session-remote', key: 'title', value: 'remote thread', seq: 7 })
        yield* Queue.offer(runtime.controlFrames, {
          type: 'projection-patch',
          sessionId: 'session-remote',
          seq: 8,
          changes: [
            { key: 'userQuestions', patch: { o: { active: { a: 0, i: [{ id: 'q-1' }] } } } },
            { key: 'title', val: 'renamed thread' },
          ],
        })
        expect(yield* Queue.take(received)).toEqual({ sessionId: 'session-remote', key: 'userQuestions', value: { active: [{ id: 'q-1' }] }, seq: 8 })
        expect(yield* Queue.take(received)).toEqual({ sessionId: 'session-remote', key: 'title', value: 'renamed thread', seq: 8 })
      }),
    ),
  )

  it.live('does not claim a blocking question', () =>
    settled(runtime =>
      Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send(question('event-1'))
        yield* eventually(interactions.list, rows => rows.length === 1)
        expect(yield* Ref.get(runtime.claims)).toEqual([])
      }),
    ),
  )

  it.live(
    'forgets deliveries when the stream ends and takes what the owner delivers again on the next one',
    () =>
      settled(runtime =>
        Effect.gen(function* () {
          const interactions = yield* RemoteInteractions
          yield* interactions.hold(runtimeId)
          yield* eventually(Ref.get(runtime.streams), count => count === 1)
          yield* runtime.send(question('event-1'))
          yield* eventually(interactions.list, rows => rows.length === 1)
          yield* runtime.dropStream
          yield* eventually(interactions.list, rows => rows.length === 0)
          yield* eventually(Ref.get(runtime.streams), count => count === 2, 2_000)
          yield* runtime.send(question('event-1'))
          const [row] = yield* eventually(interactions.list, rows => rows.length === 1)
          if (row === undefined) throw new Error('expected a held question')
          expect(row.id).toBe('event-1')
          yield* interactions.settle({ interaction: row, outcome: { kind: 'result', value: { answers: [] } } })
          expect((yield* Ref.get(runtime.results)).map(result => result.clientId)).toEqual(['client-2'])
        }),
      ),
    15_000,
  )

  it.live('ignores what it does not hold: emits, unknown events and undecodable requests', () =>
    settled(runtime =>
      Effect.gen(function* () {
        const interactions = yield* RemoteInteractions
        yield* interactions.hold(runtimeId)
        yield* eventually(Ref.get(runtime.streams), count => count === 1)
        yield* runtime.send({ type: 'emit', event: 'api-session/activity', args: ['session-remote'] })
        yield* runtime.send({ type: 'waterfall', event: 'something/else', eventId: 'event-x', agentId: 'session-remote', request: {} })
        yield* runtime.send({ type: 'waterfall', event: 'approval/request', eventId: 'event-y', agentId: 'session-remote', request: { toolName: 7 } })
        yield* runtime.send(approval('event-z'))
        const rows = yield* eventually(interactions.list, held => held.length === 1)
        expect(rows.map(row => row.id)).toEqual(['event-z'])
      }),
    ),
  )
})
