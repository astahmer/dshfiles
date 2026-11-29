import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import * as ClientConnection from '@deepseek-ai/dsh-client-connection'
import Credentials from '@deepseek-ai/dsh-credentials-local'
import { Effect, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway'
import * as ApiRemotes from '@deepseek-ai/dsh-api-remotes'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { expect, it } from 'vitest'
import { tracerLayer } from '@dshfiles/dshx/effect'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { observeOwnerInput, readOwnerInput } from '../src/owner-input-observer.js'
import { connectGateway } from '../src/connectors/gateway.js'
import { ownerInputPath, ownerInputRoute } from '../src/owner-input-feed.js'

it('observes and traces owner input metadata without an answering Client', async () => {
  using recorder = recordSpans()
  const ctx = new Context()
  const questionLifetime = new AbortController()
  const approvalLifetime = new AbortController()
  const changes: Array<ReturnType<typeof readOwnerInput>> = []
  const root = await mkdtemp(join(tmpdir(), 'remote-input-observer-'))
  try {
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(RemoteAccess)
    await ctx.plugin(TypertGatewayService)
    await ctx.plugin(ApiRemotes)
    await ctx.plugin(Credentials, { dshHome: root, watch: false })
    await ctx.plugin(ClientConnection)
    const feed = ownerInputRoute(ctx, ctx.typertGateway)
    const unmount = ctx.connection.fetch.register(feed.route)
    // Native forwarding uses only these two fields on the scoped owner (no model, session log or browser).
    const question = { id: SessionId('question-host'), ctx } as Agent
    const approval = { id: SessionId('approval-host'), ctx } as Agent
    const q = ctx
      .waterfall(
        scopeTarget(question, question),
        'user-questions/request',
        {
          agent: question,
          signal: questionLifetime.signal,
          questions: [{ id: 'private', question: 'private fixture text', options: [{ label: 'Fixture' }] }],
        },
        async (): Promise<AskUserQuestionAnswer> => ({ answers: [] }),
      )
      .catch(() => undefined)
    await expect.poll(() => readOwnerInput(ctx.typertGateway)).toEqual([{ sessionId: question.id, kinds: ['question'] }])

    const handler = ctx.connection.createSharedFetchHandler('/api')
    const peer = ctx.connection.browserPeer
    const denied = await handler.fetch(new Request(`http://127.0.0.1${ownerInputPath}`), {
      ...peer,
      principal: { kind: 'fixture-restricted' } as typeof peer.principal,
    })
    expect(denied.status).toBe(403)
    const frames: unknown[] = []
    const ready = Promise.withResolvers<void>()
    let origin = ''
    const server = createServer((req, res) => {
      if (req.url?.startsWith('/?token=')) {
        res.writeHead(303, { 'set-cookie': 'fixture=owner; Path=/' })
        res.end()
        return
      }
      if (req.headers.cookie !== 'fixture=owner') {
        res.writeHead(401)
        res.end()
        return
      }
      void handler.fetch(new Request(`${origin}${req.url ?? ''}`), peer).then(response => {
        res.writeHead(response.status, Object.fromEntries(response.headers))
        if (response.body === null) {
          res.end()
          return
        }
        const body = Readable.fromWeb(response.body)
        res.once('close', () => body.destroy())
        body.pipe(res)
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Expected a loopback port')
    origin = `http://127.0.0.1:${address.port}`
    const launchUrl = `${origin}/?token=fixture-token-12345678`
    const connection = Effect.gen(function* () {
      const gateway = yield* connectGateway({ launchUrl, transport: () => Effect.succeed({ origin, closed: Effect.never }) })
      if (gateway.inputStatus === undefined) throw new Error('Gateway did not expose input status')
      return gateway.inputStatus
    })
    const run = () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const status = yield* connection
          yield* Stream.runForEach(status, value =>
            Effect.sync(() => {
              if (value.type === 'heartbeat') return
              frames.push(value)
              ready.resolve()
            }),
          )
        }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
      )
    const first = run().catch((error: unknown) => {
      ready.reject(error)
      return error
    })
    const stop = observeOwnerInput(ctx, () => {
      changes.push(readOwnerInput(ctx.typertGateway))
    })
    try {
      await ready.promise
      const lateSnapshot = { type: 'snapshot', rows: [{ sessionId: question.id, kinds: ['question'] }] }
      expect(frames).toEqual([lateSnapshot])
      const reopened = await Effect.runPromise(
        connection.pipe(Effect.flatMap(Stream.runHead), Effect.scoped, Effect.provide(FetchHttpClient.layer), Effect.provide(tracerLayer)),
      )
      expect(reopened).toMatchObject({ _tag: 'Some', value: lateSnapshot })
      expect(JSON.stringify(recorder.span('multi-host remote input follow').attributes)).not.toContain('private')
      expect(ctx.typertGateway.hasLiveClient()).toBe(false)
      const a = ctx
        .waterfall(
          scopeTarget(approval, approval),
          'approval/request',
          {
            agent: approval,
            toolName: 'fixture-private-tool',
            signal: approvalLifetime.signal,
          },
          async (): Promise<ApprovalOutcome> => 'unavailable',
        )
        .catch(() => undefined)
      await expect
        .poll(() => changes.at(-1))
        .toEqual([
          { sessionId: approval.id, kinds: ['approval'] },
          { sessionId: question.id, kinds: ['question'] },
        ])
      await expect
        .poll(() => frames.at(-1))
        .toEqual({
          type: 'snapshot',
          rows: [
            { sessionId: approval.id, kinds: ['approval'] },
            { sessionId: question.id, kinds: ['question'] },
          ],
        })
      approvalLifetime.abort()
      await a
      await expect.poll(() => changes.at(-1)).toEqual([{ sessionId: question.id, kinds: ['question'] }])
      await expect.poll(() => frames.at(-1)).toEqual({ type: 'snapshot', rows: [{ sessionId: question.id, kinds: ['question'] }] })
      expect(ctx.typertGateway.hasLiveClient()).toBe(false)
      stop()
      const count = changes.length
      questionLifetime.abort()
      await q
      expect(readOwnerInput(ctx.typertGateway)).toEqual([])
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(changes).toHaveLength(count)
      await expect.poll(() => frames.at(-1)).toEqual({ type: 'snapshot', rows: [] })
    } finally {
      stop()
      feed.close()
      await unmount()
      await first
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  } finally {
    questionLifetime.abort()
    approvalLifetime.abort()
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
