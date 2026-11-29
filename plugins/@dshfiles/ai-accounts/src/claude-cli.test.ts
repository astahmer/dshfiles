import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeContext, type AssistantMessage, type AssistantMessageEventStream, type Message } from '@earendil-works/pi-ai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { afterEach, expect, it, vi } from 'vitest'
import { ClaudeCliSessions } from './claude-cli.js'

/**
 * Stands in for `claude -p` in stream-json mode: starts the MCP server named in `--mcp-config`, and for a user turn
 * that says "call" asks for the first tool, waits for the bridge to answer, then reports the answer; a turn that says
 * "bare" asks for the same tool without the MCP prefix and reports the rejection the real CLI writes; any other turn is
 * echoed with this process id, so a test can tell whether a process was reused.
 */
const FAKE_CLAUDE = `#!/usr/bin/env node
const { spawn } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { createInterface } = require('node:readline')
const config = JSON.parse(readFileSync(process.argv[process.argv.indexOf('--mcp-config') + 1], 'utf8'))
const server = Object.values(config.mcpServers)[0]
const mcp = spawn(server.command, server.args, { stdio: ['pipe', 'pipe', 'inherit'] })
const waiting = new Map()
let nextId = 1
createInterface({ input: mcp.stdout }).on('line', line => { const reply = JSON.parse(line); waiting.get(reply.id)?.(reply); waiting.delete(reply.id) })
const rpc = (method, params) => new Promise(resolve => { const id = nextId++; waiting.set(id, resolve); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n') })
const out = value => process.stdout.write(JSON.stringify(value) + '\\n')
const event = value => out({ type: 'stream_event', event: value })
const say = (text, stop) => {
  event({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  event({ type: 'content_block_stop', index: 0 })
  event({ type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 3 } })
  event({ type: 'message_stop' })
}
const ready = rpc('initialize', { protocolVersion: '2025-06-18' }).then(() => rpc('tools/list', {}))
createInterface({ input: process.stdin }).on('line', async line => {
  const { tools } = (await ready).result
  const text = JSON.parse(line).message.content.map(block => block.text ?? '').join('')
  if (text.includes('bare')) {
    event({ type: 'message_start', message: { usage: { input_tokens: 10 } } })
    event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_bare', name: tools[0].name } })
    event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"value":"ping"}' } })
    event({ type: 'content_block_stop', index: 0 })
    event({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } })
    event({ type: 'message_stop' })
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bare', is_error: true, content: 'No such tool available: ' + tools[0].name }] } })
    const system = readFileSync(process.argv[process.argv.indexOf('--system-prompt-file') + 1], 'utf8')
    say('the system prompt says: ' + system, 'end_turn')
    return out({ type: 'result', subtype: 'success', is_error: false })
  }
  if (!text.includes('call')) {
    say('echo ' + process.pid + ': ' + text, 'end_turn')
    return out({ type: 'result', subtype: 'success', is_error: false })
  }
  event({ type: 'message_start', message: { usage: { input_tokens: 10 } } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'mcp__dsh__' + tools[0].name } })
  event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"value":"ping"}' } })
  event({ type: 'content_block_stop', index: 0 })
  event({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } })
  event({ type: 'message_stop' })
  const answer = await rpc('tools/call', { name: tools[0].name, arguments: { value: 'ping' } })
  say('tool said ' + answer.result.content.map(block => block.text).join(''), 'end_turn')
  out({ type: 'result', subtype: 'success', is_error: false })
})
`

const directories: string[] = []
const sessions: ClaudeCliSessions[] = []
afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const finished = async (stream: AssistantMessageEventStream): Promise<AssistantMessage> => {
  for await (const event of stream) {
    if (event.type === 'done') return event.message
    if (event.type === 'error') throw new Error(event.error.errorMessage)
  }
  throw new Error('stream ended without a result')
}

const textOf = (message: AssistantMessage): string => message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')

const envReport = async (configDir: string): Promise<Record<string, string>> => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-env-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(
    executable,
    FAKE_CLAUDE.replace(
      "'echo ' + process.pid + ': ' + text",
      'JSON.stringify({ config: process.env.CLAUDE_CONFIG_DIR, storage: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR })',
    ),
  )
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => configDir, executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const context = normalizeContext({ systemPrompt: 'Synthetic.', messages: [{ role: 'user', content: 'hello', timestamp: 1 }] })
  return JSON.parse(textOf(await finished(cli.stream(model, context, { sessionId: `synthetic-${configDir}` }))))
}

it('instructs Claude to use the MCP tool prefix even after compaction', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-prompt-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(
    executable,
    FAKE_CLAUDE.replace("'echo ' + process.pid + ': ' + text", "readFileSync(process.argv[process.argv.indexOf('--system-prompt-file') + 1], 'utf8')"),
  )
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => directory, executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const context = normalizeContext({ systemPrompt: 'Synthetic.', messages: [{ role: 'user', content: 'hello', timestamp: 1 }] })
  const prompt = textOf(await finished(cli.stream(model, context, { sessionId: 'synthetic-prefix' })))
  expect(prompt).toContain('mcp__dsh__bash')
  expect(prompt).toContain('Synthetic.')
})

it('reaches the default login with CLAUDE_CONFIG_DIR unset, the keychain item the account status reads', async () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', '/synthetic/unrelated-config')
  vi.stubEnv('CLAUDE_SECURESTORAGE_CONFIG_DIR', '/synthetic/unrelated-storage')
  try {
    expect(await envReport(join(homedir(), '.claude'))).toEqual({})
    expect(await envReport('/synthetic/.claude-work')).toEqual({ config: '/synthetic/.claude-work' })
  } finally {
    vi.unstubAllEnvs()
  }
})

it('turns Claude Code "Not logged in" into a sign-in recovery naming the account login command', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-signed-out-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(
    executable,
    `#!/usr/bin/env node\nrequire('node:readline').createInterface({ input: process.stdin }).on('line', () => { process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }) + '\\n') })\n`,
  )
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => '/synthetic/.claude-work', executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const context = normalizeContext({ systemPrompt: 'Synthetic.', messages: [{ role: 'user', content: 'hello', timestamp: 1 }] })
  await expect(finished(cli.stream(model, context, { sessionId: 'synthetic-signed-out' }))).rejects.toThrow(
    "Claude Code is not signed in for this account. Sign in again from AI Accounts, or run: CLAUDE_CONFIG_DIR='/synthetic/.claude-work' claude auth login. Then retry. (Not logged in · Please run /login)",
  )
})

it('preserves native OAuth/cloud environment and drops API keys', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-env-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  const fake = FAKE_CLAUDE.replace(
    "'echo ' + process.pid + ': ' + text",
    'JSON.stringify({ config: process.env.CLAUDE_CONFIG_DIR, oauth: process.env.CLAUDE_CODE_OAUTH_TOKEN, cloud: process.env.CLAUDE_CODE_USE_VERTEX, key: process.env.ANTHROPIC_API_KEY, bearer: process.env.ANTHROPIC_AUTH_TOKEN, entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT })',
  )
  writeFileSync(executable, fake)
  chmodSync(executable, 0o755)
  vi.stubEnv('CLAUDE_CONFIG_DIR', '/synthetic/unrelated-config')
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'synthetic-oauth')
  vi.stubEnv('CLAUDE_CODE_USE_VERTEX', 'synthetic-cloud')
  vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic-unrelated-key')
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'synthetic-unrelated-bearer')
  vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'claude-desktop')
  try {
    const cli = new ClaudeCliSessions({ configDir: () => join(homedir(), '.claude'), executable })
    sessions.push(cli)
    const [model] = anthropicProvider().getModels()
    if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
    const context = normalizeContext({ systemPrompt: 'Synthetic.', messages: [{ role: 'user', content: 'hello', timestamp: 1 }] })
    const reply = await finished(cli.stream(model, context, { sessionId: 'synthetic-env' }))
    expect(JSON.parse(textOf(reply))).toEqual({ oauth: 'synthetic-oauth', cloud: 'synthetic-cloud', entrypoint: 'dsh' })
  } finally {
    vi.unstubAllEnvs()
  }
})

it('holds a tool call until DSH answers it, then continues the same claude process', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-test-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(executable, FAKE_CLAUDE)
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => join(directory, '.claude'), executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const tool = { name: 'echo_tool', description: 'Echo a value', parameters: { type: 'object', properties: { value: { type: 'string' } } } }
  const messages: Message[] = [{ role: 'user', content: 'please call the tool', timestamp: 1 }]
  const context = () => normalizeContext({ systemPrompt: 'You are inside DSH.', tools: [tool as never], messages })
  const options = { sessionId: 'session-test' }

  const first = await finished(cli.stream(model, context(), options))
  expect(first.stopReason).toBe('toolUse')
  expect(first.content).toMatchObject([{ type: 'toolCall', id: 'toolu_1', name: 'echo_tool', arguments: { value: 'ping' } }])

  messages.push(first, {
    role: 'toolResult',
    toolCallId: 'toolu_1',
    toolName: 'echo_tool',
    content: [{ type: 'text', text: 'pong' }],
    isError: false,
    timestamp: 2,
  })
  const second = await finished(cli.stream(model, context(), options))
  expect(textOf(second)).toBe('tool said pong')
  expect(second.stopReason).toBe('stop')

  messages.push(second, { role: 'user', content: 'hello again', timestamp: 3 })
  const third = await finished(cli.stream(model, context(), options))
  messages.push(third, { role: 'user', content: 'and once more', timestamp: 4 })
  const fourth = await finished(cli.stream(model, context(), options))
  const processOf = (message: AssistantMessage) => /^echo (\d+):/.exec(textOf(message))?.[1]
  expect(textOf(third)).toMatch(/: hello again$/)
  expect(processOf(fourth)).toBe(processOf(third))
})

it('never runs a bare tool name the CLI rejects, so its retry runs once and gets its own result', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-bare-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  // Like the real CLI: the bare name is answered "No such tool available" locally, then the model retries prefixed.
  writeFileSync(
    executable,
    FAKE_CLAUDE.replace(
      "event({ type: 'message_start', message: { usage: { input_tokens: 10 } } })",
      `event({ type: 'message_start', message: { usage: { input_tokens: 10 } } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_bare', name: tools[0].name } })
  event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"value":"ping"}' } })
  event({ type: 'content_block_stop', index: 0 })
  event({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } })
  event({ type: 'message_stop' })
  event({ type: 'message_start', message: { usage: { input_tokens: 10 } } })`,
    ),
  )
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => join(directory, '.claude'), executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const tool = { name: 'echo_tool', description: 'Echo a value', parameters: { type: 'object', properties: { value: { type: 'string' } } } }
  const messages: Message[] = [{ role: 'user', content: 'please call the tool', timestamp: 1 }]
  const context = () => normalizeContext({ systemPrompt: 'You are inside DSH.', tools: [tool as never], messages })
  const options = { sessionId: 'session-bare-tool' }

  const first = await finished(cli.stream(model, context(), options))
  expect(first.stopReason).toBe('toolUse')
  expect(first.content.filter(block => block.type === 'toolCall')).toMatchObject([{ id: 'toolu_1', name: 'echo_tool' }])

  messages.push(first, {
    role: 'toolResult',
    toolCallId: 'toolu_1',
    toolName: 'echo_tool',
    content: [{ type: 'text', text: 'pong' }],
    isError: false,
    timestamp: 2,
  })
  const second = await finished(cli.stream(model, context(), options))
  expect(textOf(second)).toBe('tool said pong')
})

/** A `claude` that answers "done" at once and never answers "hold", so a held request stays in flight. */
const SLOW_CLAUDE = `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const out = value => process.stdout.write(JSON.stringify(value) + '\\n')
const event = value => out({ type: 'stream_event', event: value })
createInterface({ input: process.stdin }).on('line', line => {
  if (JSON.parse(line).message.content.some(block => (block.text ?? '').includes('hold'))) return
  event({ type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 0 } } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } })
  event({ type: 'content_block_stop', index: 0 })
  event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })
  event({ type: 'message_stop' })
  out({ type: 'result', subtype: 'success', is_error: false })
})
`

const slowCli = () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-slow-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(executable, SLOW_CLAUDE)
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => join(directory, '.claude'), executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const request = (sessionId: string, text: string) =>
    cli.stream(model, normalizeContext({ systemPrompt: 'You are inside DSH.', messages: [{ role: 'user', content: text, timestamp: 1 }] }), { sessionId })
  return { cli, request }
}

it('never evicts a process whose request is still streaming, so a seventh conversation cannot end a live Turn', async () => {
  const { cli, request } = slowCli()
  const events: string[] = []
  const held = Array.from({ length: 6 }, (_, index) => {
    const stream = request(`session-held-${String(index)}`, 'hold this request')
    void (async () => {
      for await (const event of stream) if (event.type === 'error') events.push(`${String(index)}:${event.error.errorMessage ?? ''}`)
    })()
    return stream
  })

  const seventh = await finished(request('session-seventh', 'answer now'))

  expect(textOf(seventh)).toBe('done')
  expect(held).toHaveLength(6)
  expect(cli.processCount).toBe(7)
  await new Promise(resolve => setTimeout(resolve, 200))
  expect(events).toEqual([])
})

it('evicts the least recently used settled process once the cap is reached', async () => {
  const { cli, request } = slowCli()
  for (let index = 0; index < 6; index += 1) await finished(request(`session-settled-${String(index)}`, 'answer now'))
  expect(cli.processCount).toBe(6)

  await finished(request('session-next', 'answer now'))

  expect(cli.processCount).toBe(6)
})

/** A `claude` that writes a stray non-JSON line before every answer, as a CLI warning would. */
const NOISY_CLAUDE = `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const out = value => process.stdout.write(JSON.stringify(value) + '\\n')
const event = value => out({ type: 'stream_event', event: value })
createInterface({ input: process.stdin }).on('line', () => {
  process.stdout.write('Warning: this is not JSON\\n')
  event({ type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 0 } } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'still here' } })
  event({ type: 'content_block_stop', index: 0 })
  event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } })
  event({ type: 'message_stop' })
  out({ type: 'result', subtype: 'success', is_error: false })
})
`

/** A `claude` that answers stdin lines one by one, slowly, the way the real CLI does. */
const PER_LINE_CLAUDE = `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const out = value => process.stdout.write(JSON.stringify(value) + '\\n')
const event = value => out({ type: 'stream_event', event: value })
const queue = []
let busy = false
const pump = () => {
  if (busy) return
  const text = queue.shift()
  if (text === undefined) return
  busy = true
  setTimeout(() => {
    event({ type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 0 } } })
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'answered: ' + text } })
    event({ type: 'content_block_stop', index: 0 })
    event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } })
    event({ type: 'message_stop' })
    out({ type: 'result', subtype: 'success', is_error: false })
    busy = false
    pump()
  }, 150)
}
createInterface({ input: process.stdin }).on('line', line => {
  queue.push(JSON.parse(line).message.content.map(block => block.text ?? '').join(''))
  pump()
})
`

it('answers one step from one CLI turn, so a stale turn never answers the next prompt', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-batch-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(executable, PER_LINE_CLAUDE)
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => join(directory, '.claude'), executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const messages: Message[] = [{ role: 'user', content: 'first prompt', timestamp: 1 }]
  const context = () => normalizeContext({ systemPrompt: 'You are inside DSH.', messages })
  const options = { sessionId: 'session-batch' }

  const first = await finished(cli.stream(model, context(), options))
  expect(textOf(first)).toBe('answered: first prompt')

  // DSH appends a runtime snapshot as a second user message in the same step.
  messages.push(
    first,
    { role: 'user', content: 'the answers to the plan questions', timestamp: 2 },
    { role: 'user', content: 'a runtime snapshot', timestamp: 3 },
  )
  const second = await finished(cli.stream(model, context(), options))
  expect(textOf(second)).toContain('the answers to the plan questions')

  await new Promise(resolve => setTimeout(resolve, 400))
  messages.push(second, { role: 'user', content: 'a brand new prompt', timestamp: 4 })
  const third = await finished(cli.stream(model, context(), options))

  expect(textOf(third)).toBe('answered: a brand new prompt')
})

/**
 * A `claude` that runs stdin lines strictly one turn after another, like the real CLI: "call" asks for the first tool
 * and waits for the bridge, then reports everything the tool result held; "twice" is answered, then answered again
 * unprompted (an orphan turn); any other line is answered with its text. Every answer names the process id.
 */
const TURN_CLAUDE = `#!/usr/bin/env node
const { spawn } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { createInterface } = require('node:readline')
const config = JSON.parse(readFileSync(process.argv[process.argv.indexOf('--mcp-config') + 1], 'utf8'))
const server = Object.values(config.mcpServers)[0]
const mcp = spawn(server.command, server.args, { stdio: ['pipe', 'pipe', 'inherit'] })
const waiting = new Map()
let nextId = 1
createInterface({ input: mcp.stdout }).on('line', line => { const reply = JSON.parse(line); waiting.get(reply.id)?.(reply); waiting.delete(reply.id) })
const rpc = (method, params) => new Promise(resolve => { const id = nextId++; waiting.set(id, resolve); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n') })
const out = value => process.stdout.write(JSON.stringify(value) + '\\n')
const event = value => out({ type: 'stream_event', event: value })
const say = (text, stop) => {
  event({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 0 } } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  event({ type: 'content_block_stop', index: 0 })
  event({ type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 3 } })
  event({ type: 'message_stop' })
}
const ready = rpc('initialize', { protocolVersion: '2025-06-18' }).then(() => rpc('tools/list', {}))
const turn = async text => {
  const { tools } = (await ready).result
  if (text.includes('please call the tool')) {
    event({ type: 'message_start', message: { usage: { input_tokens: 10 } } })
    event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'mcp__dsh__' + tools[0].name } })
    event({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"value":"ping"}' } })
    event({ type: 'content_block_stop', index: 0 })
    event({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } })
    event({ type: 'message_stop' })
    const answer = await rpc('tools/call', { name: tools[0].name, arguments: { value: 'ping' } })
    say(process.pid + ' tool said ' + answer.result.content.map(block => block.text ?? '').join(' | '), 'end_turn')
  } else {
    say(process.pid + ' answered: ' + text, 'end_turn')
    if (text === 'answer twice') say(process.pid + ' unprompted answer', 'end_turn')
  }
  out({ type: 'result', subtype: 'success', is_error: false })
}
let queue = Promise.resolve()
createInterface({ input: process.stdin }).on('line', line => {
  const text = JSON.parse(line).message.content.map(block => block.text ?? '').join('')
  queue = queue.then(() => turn(text))
})
`

const turnCli = () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-turns-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(executable, TURN_CLAUDE)
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => join(directory, '.claude'), executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const tool = { name: 'echo_tool', description: 'Echo a value', parameters: { type: 'object', properties: { value: { type: 'string' } } } }
  return { cli, model, context: (messages: Message[]) => normalizeContext({ systemPrompt: 'You are inside DSH.', tools: [tool as never], messages }) }
}

const processOf = (message: AssistantMessage) => /^(\d+) /.exec(textOf(message))?.[1]

it('delivers a user message that arrives with tool results inside the running turn, so the next prompt gets a fresh answer', async () => {
  const { cli, model, context } = turnCli()
  const options = { sessionId: 'session-mid-turn-user' }
  const messages: Message[] = [{ role: 'user', content: 'please call the tool', timestamp: 1 }]

  const first = await finished(cli.stream(model, context(messages), options))
  expect(first.stopReason).toBe('toolUse')

  // One step carries the tool result and a user message (a time note, a next-step event, or a steer).
  messages.push(
    first,
    { role: 'toolResult', toolCallId: 'toolu_1', toolName: 'echo_tool', content: [{ type: 'text', text: 'pong' }], isError: false, timestamp: 2 },
    { role: 'user', content: 'a note sent during the turn', timestamp: 3 },
  )
  const second = await finished(cli.stream(model, context(messages), options))
  expect(textOf(second)).toContain('tool said pong')
  expect(textOf(second)).toContain('a note sent during the turn')

  // Leave time for any separate CLI turn to answer while no step listens.
  await new Promise(resolve => setTimeout(resolve, 400))
  messages.push(second, { role: 'user', content: 'a brand new prompt', timestamp: 4 })
  const third = await finished(cli.stream(model, context(messages), options))

  expect(textOf(third)).toMatch(/ answered: a brand new prompt$/)
  expect(processOf(third)).toBe(processOf(second))
})

it('replays into a new process instead of handing out an orphan CLI turn as the next answer', async () => {
  const { cli, model, context } = turnCli()
  const options = { sessionId: 'session-orphan-turn' }
  const messages: Message[] = [{ role: 'user', content: 'answer twice', timestamp: 1 }]

  const first = await finished(cli.stream(model, context(messages), options))
  expect(textOf(first)).toMatch(/ answered: answer twice$/)

  await new Promise(resolve => setTimeout(resolve, 400))
  messages.push(first, { role: 'user', content: 'a brand new prompt', timestamp: 2 })
  const second = await finished(cli.stream(model, context(messages), options))

  expect(textOf(second)).toContain('a brand new prompt')
  expect(textOf(second)).not.toContain('unprompted answer')
  expect(processOf(second)).not.toBe(processOf(first))
  expect(cli.processCount).toBe(1)
})

it('skips a non-JSON line from the CLI instead of throwing out of its stdout handler', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-noisy-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(executable, NOISY_CLAUDE)
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => join(directory, '.claude'), executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const context = normalizeContext({ systemPrompt: 'You are inside DSH.', messages: [{ role: 'user', content: 'hello', timestamp: 1 }] })

  const message = await finished(cli.stream(model, context, { sessionId: 'session-noisy' }))

  expect(textOf(message)).toBe('still here')
})

const IDLE_PROCESS_TIMEOUT_MS = 30 * 60_000

it('names every DSH tool with the MCP prefix and corrects a bare name on the next turn', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-bare-name-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(executable, FAKE_CLAUDE)
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => join(directory, '.claude'), executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const tool = { name: 'echo_tool', description: 'Echo a value', parameters: { type: 'object', properties: { value: { type: 'string' } } } }
  const messages: Message[] = [{ role: 'user', content: 'call the tool bare', timestamp: 1 }]
  const context = () => normalizeContext({ systemPrompt: 'You are inside DSH.', tools: [tool as never], messages })
  const options = { sessionId: 'session-bare-name' }

  const first = await finished(cli.stream(model, context(), options))
  // The system prompt spells out the full name, so a model reading a compacted summary still has the mapping.
  expect(textOf(first)).toContain('You are inside DSH.')
  expect(textOf(first)).toContain('mcp__dsh__echo_tool')

  messages.push(first, { role: 'user', content: 'carry on', timestamp: 2 })
  const second = await finished(cli.stream(model, context(), options))
  expect(textOf(second)).toContain('carry on')
  expect(textOf(second)).toContain('Call mcp__dsh__echo_tool.')
  // One correction, not one per observation of the same rejected call.
  expect(textOf(second).match(/mcp__dsh__echo_tool\./gu)).toHaveLength(1)
})

it('keeps a claude process that is awaiting a tool call past the idle timeout', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-cli-held-'))
  directories.push(directory)
  const executable = join(directory, 'claude')
  writeFileSync(executable, FAKE_CLAUDE)
  chmodSync(executable, 0o755)
  const cli = new ClaudeCliSessions({ configDir: () => join(directory, '.claude'), executable })
  sessions.push(cli)
  const [model] = anthropicProvider().getModels()
  if (model === undefined) throw new Error('pi-ai lists no Anthropic model')
  const tool = { name: 'echo_tool', description: 'Echo a value', parameters: { type: 'object', properties: { value: { type: 'string' } } } }
  const messages: Message[] = [{ role: 'user', content: 'please call the tool', timestamp: 1 }]
  const context = () => normalizeContext({ systemPrompt: 'You are inside DSH.', tools: [tool as never], messages })
  const options = { sessionId: 'session-held-tool' }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const first = await finished(cli.stream(model, context(), options))
    expect(first.stopReason).toBe('toolUse')
    expect(cli.processCount).toBe(1)

    vi.advanceTimersByTime(IDLE_PROCESS_TIMEOUT_MS + 1)
    expect(cli.processCount).toBe(1)

    messages.push(first, {
      role: 'toolResult',
      toolCallId: 'toolu_1',
      toolName: 'echo_tool',
      content: [{ type: 'text', text: 'pong' }],
      isError: false,
      timestamp: 2,
    })
    const second = await finished(cli.stream(model, context(), options))
    expect(textOf(second)).toBe('tool said pong')
    expect(cli.processCount).toBe(1)

    vi.advanceTimersByTime(IDLE_PROCESS_TIMEOUT_MS + 1)
    expect(cli.processCount).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
