import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { createServer as createNetServer, type Server as NetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Schema from 'effect/Schema'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { createTestHost, type TestHost } from '@dshfiles/dshx/testing'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import multiHostHost from '../src/host.js'

// The wire shape of each failure class a multi-host API call surfaces. Two shapes exist: value handlers report
// `{ ok: false, code, message }`, and failing Effect handlers reach the wire as their tagged error's own code. Both keep
// the domain code; the facade's generic `multi-host-handler-error` is gone.

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-ssh.mjs')
const originalPath = process.env.PATH
const originalHome = process.env.DSH_HOME
const temporary: string[] = []
const servers: Server[] = []
let host: TestHost
let managerHome: string

const wireEnvelope = Schema.Struct({
  result: Schema.Union([
    Schema.Struct({ ok: Schema.Literal(true), value: Schema.Struct({ output: Schema.Unknown }) }),
    Schema.Struct({ ok: Schema.Literal(false), error: Schema.Struct({ code: Schema.String, message: Schema.String }) }),
  ]),
})
const failedOutput = Schema.Struct({ ok: Schema.Literal(false), code: Schema.String, message: Schema.String })

type WireOutcome =
  | { readonly shape: 'value'; readonly code: string; readonly message: string }
  | { readonly shape: 'error'; readonly code: string; readonly message: string }
  | { readonly shape: 'success' }

type ApiInput = Parameters<TestHost['connection']['requestApi']>[0]['input']

const request = async (method: string, input: ApiInput) => {
  const response = await host.connection.requestApi({ packageId: '@dshfiles/multi-host', apiId: 'multi-host', method, version: 1, input })
  return Schema.decodeUnknownSync(wireEnvelope)(await response.json())
}

const call = async (method: string, input: ApiInput): Promise<WireOutcome> => {
  const envelope = await request(method, input)
  if (!envelope.result.ok) return { shape: 'error', code: envelope.result.error.code, message: envelope.result.error.message }
  const failed = Schema.decodeUnknownOption(failedOutput)(envelope.result.value.output)
  if (failed._tag === 'Some') return { shape: 'value', code: failed.value.code, message: failed.value.message }
  return { shape: 'success' }
}

const withSshStderr = async <Result>(stderr: string, run: () => Promise<Result>): Promise<Result> => {
  process.env.FAKE_SSH_FORCE_STDERR = stderr
  try {
    return await run()
  } finally {
    delete process.env.FAKE_SSH_FORCE_STDERR
  }
}

const portOf = (server: Pick<NetServer, 'address'>): number => Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))(server.address()).port

const closedPort = async (): Promise<number> => {
  const server = createNetServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = portOf(server)
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

/** A loopback DSH that accepts the launch handoff but serves no multi-host identity API. */
const runtimeWithoutIdentity = async (): Promise<number> => {
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url?.startsWith('/?token=')) {
      response.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-fixture=1; Path=/; HttpOnly' })
      response.end()
      return
    }
    request.resume()
    request.on('end', () => {
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('not found')
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return portOf(server)
}

const sshTestInput = (remoteHome: string) => ({ name: 'Box', sshTarget: 'tester@box', remoteHome })

const localRuntime = (port: number) => ({
  hostId: 'local-host',
  name: 'Local runtime',
  locator: { kind: 'local', launchUrl: `http://127.0.0.1:${port}/?token=fixture-token-12345678` },
})

beforeAll(async () => {
  const home = await mkdtemp(join(tmpdir(), 'multi-host-wire-home-'))
  managerHome = home
  const bin = await mkdtemp(join(tmpdir(), 'multi-host-wire-bin-'))
  temporary.push(home, bin)
  await writeFile(join(bin, 'ssh'), `#!/bin/sh\nexec "${process.execPath}" "${fixturePath}" "$@"\n`)
  await chmod(join(bin, 'ssh'), 0o755)
  process.env.PATH = `${bin}:${originalPath ?? ''}`
  process.env.DSH_HOME = home
  host = await createTestHost()
  // The real Host provides DSH's subprocess runtime; ssh runs through it.
  await host.ctx.plugin(LocalSubprocessRuntime)
  await host.mount(multiHostHost, { packageId: '@dshfiles/multi-host', config: {} })
  expect(await call('hostUpsert', { id: 'local-host', name: 'Local', connector: { kind: 'local' } })).toEqual({ shape: 'success' })
})

afterAll(async () => {
  await host.dispose()
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
  process.env.PATH = originalPath
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true })
})

describe('multi-host wire failures by class', () => {
  const cases: ReadonlyArray<{ readonly name: string; readonly run: () => Promise<WireOutcome>; readonly expected: Record<string, string> }> = [
    {
      name: 'unknown runtime, value handler (runtimePing)',
      run: () => call('runtimePing', { runtimeId: 'missing-runtime' }),
      expected: { shape: 'value', code: 'runtime-not-found' },
    },
    {
      name: 'unknown runtime, native RPC handler (runtimeCall)',
      run: () => call('runtimeCall', { runtimeId: 'missing-runtime', request: { namespace: 'session', method: 'list', args: {} } }),
      expected: { shape: 'value', code: 'runtime-not-found' },
    },
    {
      name: 'unknown runtime, status handler (runtimeStatus)',
      run: () => call('runtimeStatus', { runtimeId: 'missing-runtime' }),
      expected: { shape: 'value', code: 'runtime-not-found' },
    },
    {
      // These three used to reach the wire as the generic `multi-host-handler-error`: `effectHandler` flattened every
      // thrown failure into it. Handlers are Effect handlers with the domain's own tagged errors now, so each keeps
      // its own wire code, like the value handlers above always did.
      name: 'unknown runtime, failing Effect handler (runtimeOpenView) keeps its domain code',
      run: () => call('runtimeOpenView', { runtimeId: 'missing-runtime' }),
      expected: { shape: 'error', code: 'runtime-not-found' },
    },
    {
      name: 'unknown runtime, failing Effect handler (sessionCursor) keeps its domain code',
      run: () => call('sessionCursor', { runtimeId: 'missing-runtime', sessionId: 'session-1' }),
      expected: { shape: 'error', code: 'runtime-not-found' },
    },
    {
      name: 'unknown host, failing Effect handler (hostSetHidden) keeps its domain code',
      run: () => call('hostSetHidden', { id: 'missing-host', hidden: true }),
      expected: { shape: 'error', code: 'host-not-found' },
    },
    {
      name: 'unknown host remove is a no-op, not a failure',
      run: () => call('hostRemove', { id: 'missing-host', removeDirectory: false }),
      expected: { shape: 'success' },
    },
    {
      name: 'gateway unreachable on registration',
      run: async () => call('runtimeUpsert', localRuntime(await closedPort())),
      expected: { shape: 'value', code: 'gateway-unreachable' },
    },
    {
      name: 'runtime without the identity API on registration',
      run: async () => call('runtimeUpsert', localRuntime(await runtimeWithoutIdentity())),
      expected: { shape: 'value', code: 'identity-unavailable' },
    },
    {
      name: 'ssh authentication failure (testConnection)',
      run: () => withSshStderr('tester@box: Permission denied (publickey).', () => call('testConnection', sshTestInput('/home/tester/.dsh'))),
      expected: { shape: 'value', code: 'ssh-authentication-failed' },
    },
    {
      name: 'ssh host key rejected (testConnection)',
      run: () => withSshStderr('Host key verification failed.', () => call('testConnection', sshTestInput('/home/tester/.dsh'))),
      expected: { shape: 'value', code: 'host-key-rejected' },
    },
    {
      name: 'ssh host unresolved (discoverHomes)',
      run: () => withSshStderr('ssh: Could not resolve hostname box', () => call('discoverHomes', { sshTarget: 'tester@box' })),
      expected: { shape: 'value', code: 'ssh-host-unresolved' },
    },
    {
      name: 'ssh unreachable (discoverHomes)',
      run: () => withSshStderr('ssh: connect to host box port 22: Connection refused', () => call('discoverHomes', { sshTarget: 'tester@box' })),
      expected: { shape: 'value', code: 'ssh-unreachable' },
    },
    {
      name: 'remote home without a launch file (testConnection)',
      run: async () => {
        const remoteHome = await mkdtemp(join(tmpdir(), 'multi-host-wire-remote-'))
        temporary.push(remoteHome)
        return call('testConnection', sshTestInput(remoteHome))
      },
      expected: { shape: 'value', code: 'runtime-not-running' },
    },
    {
      name: 'input outside the API schema',
      run: () => call('runtimePing', { runtimeId: '' }),
      expected: { shape: 'error', code: 'contract' },
    },
  ]

  test.each(cases)('$name', async ({ run, expected }) => {
    const outcome = await run()
    expect(outcome).toMatchObject(expected)
    if (outcome.shape !== 'success') expect(outcome.message.length).toBeGreaterThan(0)
  })

  test('the registered answer tool cannot submit a continued reply; a browser still reaches owner lookup', async () => {
    const input = { sessionId: 'not-registered', callId: 'fixture-call', answer: { answers: [{ id: 'q', selected: ['Choice'] }] } }
    const result = await host.runTool({ name: 'multi_host_answer_question', arguments: input })
    expect(result).toMatchObject({ isError: false, value: { ok: false, code: 'question-human-answer-required' } })
    expect(await call('sessionQuestionAnswer', input)).toMatchObject({ shape: 'value', code: 'session/not-remote' })
  })

  test('keeps human-only remote intents on the owner’s foreground waterfall', async () => {
    const runtimeId = '23232323-2323-4323-8323-232323232323'
    const sessionId = 'fixture-intent-session'
    const identity = {
      protocolVersion: 1,
      runtimeId,
      profile: 'fixture',
      homeLeaf: 'fixture',
      dshVersion: '0.2.2-rc.2',
      capabilities: ['workspace', 'session', 'agent'],
    }
    const deadline = new AbortController()
    const received: unknown[] = []
    const requestSchema = Schema.fromJsonString(Schema.Struct({ rpcId: Schema.String, payload: Schema.Unknown }))
    const server = createServer(async (req, res) => {
      if (req.method === 'GET' && req.url?.startsWith('/?token=')) {
        res.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-fixture=1; Path=/; HttpOnly' }).end()
        return
      }
      const chunks: string[] = []
      req.setEncoding('utf8')
      for await (const chunk of req) chunks.push(String(chunk))
      const decoded = Schema.decodeUnknownOption(requestSchema)(chunks.join(''))
      if (decoded._tag === 'None') {
        res.writeHead(400).end()
        return
      }
      const { rpcId, payload } = decoded.value
      if (req.url?.endsWith('/identity')) {
        res.end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value: { version: 1, output: identity } } }))
      } else if (req.url === '/api/$events/result') {
        received.push(payload)
        res.end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true } }))
      } else {
        res.writeHead(404).end()
      }
    })
    servers.push(server)
    const mux = new WebSocketServer({ server })
    mux.on('connection', socket => {
      socket.on('message', raw => {
        const opening = Schema.decodeUnknownOption(
          Schema.fromJsonString(Schema.Struct({ type: Schema.Literal('open'), endpoint: Schema.String, streamId: Schema.String })),
        )(String(raw))
        if (opening._tag === 'None' || opening.value.endpoint !== '$events') return
        const send = (value: unknown) => socket.send(JSON.stringify({ type: 'item', streamId: opening.value.streamId, value }))
        send({ type: 'ready', clientId: 'owner-fixture' })
        for (const [eventId, intent] of [
          ['ordinary', undefined],
          ['review', { kind: 'plan-review', approve: 'Continue' }],
          ['approval-intent', { kind: 'approval', approve: 'Continue', reject: 'Stop' }],
        ] as const) {
          send({
            type: 'waterfall',
            event: 'user-questions/request',
            eventId,
            agentId: sessionId,
            request: {
              questions: [
                {
                  id: 'q',
                  question: 'Fixture?',
                  detail: 'Fixture scope',
                  options: [{ label: 'Continue' }, { label: 'Stop' }],
                  ...(intent === undefined ? {} : { intent }),
                },
              ],
            },
          })
        }
      })
      deadline.signal.addEventListener('abort', () => socket.terminate(), { once: true })
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      expect(await call('runtimeUpsert', localRuntime(portOf(server)))).toEqual({ shape: 'success' })
      const dir = join(managerHome, 'plugins', 'multi-host')
      await writeFile(
        join(dir, 'threads.json'),
        JSON.stringify({ schemaVersion: 1, threads: [{ sessionId, runtimeId, cwd: '', title: '', createdAt: '2026-11-29T00:00:00.000Z' }] }),
      )
      await vi.waitFor(async () =>
        expect(await request('sessionInteractions', { sessionId })).toMatchObject({
          result: {
            ok: true,
            value: { output: { interactions: expect.arrayContaining([{ id: 'approval-intent', runtimeId, sessionId, request: expect.any(Object) }]) } },
          },
        }),
      )
      const answer = { answers: [{ id: 'q', selected: ['Continue'] }] }
      const relay = (interactionId: string) => host.runTool({ name: 'multi_host_answer_question', arguments: { sessionId, interactionId, answer } })
      for (const interactionId of ['review', 'approval-intent']) {
        expect(await relay(interactionId)).toMatchObject({ isError: false, value: { ok: false, code: 'question-human-answer-required' } })
      }
      expect(received).toEqual([])
      expect(await relay('ordinary')).toMatchObject({ isError: false, value: { ok: true, accepted: true } })
      expect(await request('sessionQuestionAnswer', { sessionId, interactionId: 'approval-intent', answer })).toMatchObject({
        result: { ok: true, value: { output: { ok: true, accepted: true } } },
      })
      expect(received).toEqual([
        { args: { clientId: 'owner-fixture', eventId: 'ordinary', outcome: { kind: 'result', value: answer } } },
        { args: { clientId: 'owner-fixture', eventId: 'approval-intent', outcome: { kind: 'result', value: answer } } },
      ])
    } finally {
      deadline.abort()
      mux.close()
    }
  })

  test('forwards an exact browser continued-answer call and respects the owner’s stale-call refusal', async () => {
    const runtimeId = '13131313-1313-4313-8313-131313131313'
    const sessionId = 'fixture-remote-session'
    const callId = 'fixture-continued-call'
    const identity = {
      protocolVersion: 1,
      runtimeId,
      profile: 'fixture',
      homeLeaf: 'fixture',
      dshVersion: '0.2.2-rc.2',
      capabilities: ['workspace', 'session', 'agent'],
    }
    const received: unknown[] = []
    const rpc = Schema.fromJsonString(Schema.Struct({ rpcId: Schema.String, payload: Schema.Struct({ args: Schema.optional(Schema.Unknown) }) }))
    const server = createServer(async (req, res) => {
      if (req.method === 'GET' && req.url?.startsWith('/?token=')) {
        res.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-fixture=1; Path=/; HttpOnly' })
        res.end()
        return
      }
      const chunks: string[] = []
      req.setEncoding('utf8')
      for await (const chunk of req) chunks.push(String(chunk))
      const decoded = Schema.decodeUnknownOption(rpc)(chunks.join(''))
      if (decoded._tag === 'None') {
        res.writeHead(400).end()
        return
      }
      const { rpcId, payload } = decoded.value
      if (req.url?.endsWith('/identity')) {
        res.end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value: { version: 1, output: identity } } }))
        return
      }
      if (req.url === '/api/userQuestions/answer') {
        received.push(payload.args)
        const accepted = Schema.is(Schema.Struct({ agentId: Schema.Literal(sessionId), callId: Schema.Literal(callId) }))(payload.args)
        res.end(JSON.stringify({ type: 'server-response', rpcId, result: { ok: true, value: accepted } }))
        return
      }
      res.writeHead(404).end()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    expect(await call('runtimeUpsert', localRuntime(portOf(server)))).toEqual({ shape: 'success' })
    const dir = join(managerHome, 'plugins', 'multi-host')
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'threads.json'),
      JSON.stringify({ schemaVersion: 1, threads: [{ sessionId, runtimeId, cwd: '', title: '', createdAt: '2026-11-29T00:00:00.000Z' }] }),
    )
    const answer = { answers: [{ id: 'q', selected: ['Choice'] }] }
    const input = { sessionId, callId, answer }
    const agent = await host.runTool({ name: 'multi_host_answer_question', arguments: input })
    expect(agent).toMatchObject({ isError: false, value: { ok: false, code: 'question-human-answer-required' } })
    expect(received).toEqual([])
    expect(await request('sessionQuestionAnswer', input)).toMatchObject({ result: { ok: true, value: { output: { ok: true, accepted: true } } } })
    expect(await request('sessionQuestionAnswer', { ...input, callId: 'stale' })).toMatchObject({
      result: { ok: true, value: { output: { ok: true, accepted: false } } },
    })
    expect(received).toEqual([
      { agentId: sessionId, callId, answer },
      { agentId: sessionId, callId: 'stale', answer },
    ])
  })

  test('a failed connection test still reports the hops that ran', async () => {
    const remoteHome = await mkdtemp(join(tmpdir(), 'multi-host-wire-remote-'))
    temporary.push(remoteHome)
    const response = await host.connection.requestApi({
      packageId: '@dshfiles/multi-host',
      apiId: 'multi-host',
      method: 'testConnection',
      version: 1,
      input: sshTestInput(remoteHome),
    })
    const envelope = Schema.decodeUnknownSync(wireEnvelope)(await response.json())
    if (!envelope.result.ok) throw new Error(envelope.result.error.message)
    expect(envelope.result.value.output).toMatchObject({
      ok: false,
      code: 'runtime-not-running',
      steps: [
        { step: 'ssh', ok: true },
        { step: 'runtime', ok: false, code: 'runtime-not-running' },
      ],
    })
  })
})
