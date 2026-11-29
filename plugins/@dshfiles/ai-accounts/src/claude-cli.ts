import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, promises as fsPromises, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type ImageContent,
  type Model,
  type SimpleStreamOptions,
  type TextContent,
  type Tool,
  type TranscriptContext,
} from '@earendil-works/pi-ai'
import * as Schema from 'effect/Schema'
import { ClaudeAccountModel } from './claude-account.js'
import { MCP_BRIDGE_SOURCE, bridgeCallSchema, CliBridge } from './cli-bridge.js'
import { AiAccountsSchema } from './effect-schema.js'

/**
 * Claude through the official Claude Code CLI instead of the Messages API.
 *
 * A Team or Max seat's Claude Code allowance only covers requests Claude Code itself makes; the same OAuth token sent
 * over HTTP by another client is billed to the organization's extra usage (a 429 "monthly spend limit" once that cap is
 * reached, while the seat still has quota). Each DSH conversation therefore drives one `claude -p` process in
 * stream-json mode with DSH's own system prompt and no built-in tools. DSH's tools reach it through a small MCP server
 * this module starts: when Claude calls one, the call is held, the DSH step ends with `toolUse`, and the tool result in
 * DSH's next request releases it, so the same process continues the turn.
 */

const MCP_SERVER_NAME = 'dsh'
const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`
/** A process nobody asked for in this long is stopped; the next request replays the transcript into a new one. */
const IDLE_PROCESS_MS = 30 * 60_000
/** Each process is a full Claude Code runtime (~150 MB); past this many, the least recently used one stops. */
const MAX_PROCESSES = 6
/** Held tool calls wait for DSH, which may run a tool for hours. */
const MCP_TOOL_TIMEOUT_MS = 24 * 60 * 60_000

/**
 * DSH's tools reach Claude Code only through MCP, so the CLI exposes them as `mcp__dsh__<name>` and rejects a bare
 * name itself: "No such tool available". A model reading its own compacted summary called the bare names it saw there,
 * and every one of those calls failed. The bridge cannot change the CLI's rejection, so it states the mapping wherever
 * it controls the prompt (system prompt, replay of an older conversation) and corrects the next turn when the CLI
 * reports one anyway.
 */
const toolNameRules = (tools: readonly Tool[]): string =>
  [
    '## Calling DSH tools',
    `Every DSH tool is an MCP tool on the \`${MCP_SERVER_NAME}\` server: call it by its full name, \`${MCP_TOOL_PREFIX}<name>\`. A bare name such as bash is not a tool, and Claude Code rejects it with "No such tool available" instead of running anything.`,
    `Available: ${tools.map(tool => `${MCP_TOOL_PREFIX}${tool.name}`).join(', ')}`,
    'This holds for names copied from a conversation summary too: a summary that shows `bash` still means `mcp__dsh__bash`.',
  ].join('\n')

/** A tool result block as text or as content blocks, which are the two shapes the CLI writes. */
const cliToolResultPartSchema = Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })

/** A tool result the CLI produced itself, including the rejection of a tool name it does not expose. */
const cliToolResultBlockSchema = Schema.Struct({
  type: Schema.String,
  is_error: Schema.optional(Schema.Boolean),
  content: Schema.optional(Schema.Union([Schema.String, Schema.Array(cliToolResultPartSchema)])),
})

/** Bare tool names the CLI answered with "No such tool available", which it reports as an error tool result. */
const rejectedToolNames = (blocks: readonly (typeof cliToolResultBlockSchema.Type)[]): readonly string[] =>
  blocks.flatMap(block => {
    if (block.type !== 'tool_result' || block.is_error !== true) return []
    return [...toolResultText(block.content).matchAll(/No such tool available:?\s*([\w-]+)/gu)].flatMap(match => (match[1] === undefined ? [] : [match[1]]))
  })

type ToolResultContent = NonNullable<(typeof cliToolResultBlockSchema.Type)['content']>

const isTextParts = (content: ToolResultContent): content is readonly (typeof cliToolResultPartSchema.Type)[] => Array.isArray(content)

/** A tool result's text: one string, or content blocks carrying one. */
const toolResultText = (content: ToolResultContent | undefined): string => {
  if (content === undefined) return ''
  if (isTextParts(content)) return content.flatMap(part => (part.text === undefined ? [] : [part.text])).join('\n')
  return content
}

/** A tool_use block's streamed input: JSON text holding an object. */
const toolInputSchema = Schema.Record(Schema.String, Schema.Json)

const contentBlockSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('text') }),
  Schema.Struct({ type: Schema.Literal('thinking') }),
  Schema.Struct({ type: Schema.Literal('redacted_thinking') }),
  Schema.Struct({ type: Schema.Literal('tool_use'), id: Schema.String, name: Schema.String }),
])
const usageSchema = Schema.optional(
  Schema.Struct({
    input_tokens: Schema.optional(Schema.Number.check(Schema.isFinite())),
    output_tokens: Schema.optional(Schema.Number.check(Schema.isFinite())),
    cache_read_input_tokens: Schema.optional(Schema.Number.check(Schema.isFinite())),
    cache_creation_input_tokens: Schema.optional(Schema.Number.check(Schema.isFinite())),
  }),
)
const streamEventSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('message_start'), message: Schema.Struct({ usage: usageSchema }) }),
  Schema.Struct({ type: Schema.Literal('content_block_start'), index: Schema.Number.check(Schema.isFinite()), content_block: contentBlockSchema }),
  Schema.Struct({
    type: Schema.Literal('content_block_delta'),
    index: Schema.Number.check(Schema.isFinite()),
    delta: Schema.Union([
      Schema.Struct({ type: Schema.Literal('text_delta'), text: Schema.String }),
      Schema.Struct({ type: Schema.Literal('thinking_delta'), thinking: Schema.String }),
      Schema.Struct({ type: Schema.Literal('input_json_delta'), partial_json: Schema.String }),
      Schema.Struct({ type: Schema.Literal('signature_delta') }),
      Schema.Struct({ type: Schema.Literal('citations_delta') }),
    ]),
  }),
  Schema.Struct({ type: Schema.Literal('content_block_stop'), index: Schema.Number.check(Schema.isFinite()) }),
  Schema.Struct({
    type: Schema.Literal('message_delta'),
    delta: Schema.Struct({ stop_reason: Schema.optional(Schema.NullOr(Schema.String)) }),
    usage: usageSchema,
  }),
  Schema.Struct({ type: Schema.Literal('message_stop') }),
  Schema.Struct({ type: Schema.Literal('ping') }),
])
type StreamEvent = typeof streamEventSchema.Type

const cliLineSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('stream_event'), event: Schema.Unknown }),
  // A turn of tool results the CLI wrote itself, which is where a rejected tool name is reported.
  Schema.Struct({
    type: Schema.Literal('user'),
    message: Schema.Struct({ content: Schema.Array(cliToolResultBlockSchema) }),
  }),
  Schema.Struct({
    type: Schema.Literal('result'),
    is_error: Schema.optional(Schema.Boolean),
    subtype: Schema.optional(Schema.String),
    result: Schema.optional(Schema.String),
  }),
  Schema.Struct({ type: Schema.String }),
])

/** Where a held tool call stands: Claude asked for it, DSH answered it, or both (then it is released). */
interface HeldCall {
  bridgeId?: string | number
  socket?: Socket
  result?: { readonly content: readonly unknown[]; readonly isError: boolean }
}

/** Where a process stands: spawned and not yet attached, idle with its reap timer, streaming a step, holding tool calls, or gone. */
type SessionPhase =
  | { readonly kind: 'starting' }
  | { readonly kind: 'idle'; readonly timer: NodeJS.Timeout }
  | { readonly kind: 'streaming'; readonly sink: (event: CliEvent) => void }
  | { readonly kind: 'awaitingTools' }
  | { readonly kind: 'dead' }

interface Session {
  readonly key: string
  readonly signature: string
  readonly child: ChildProcessWithoutNullStreams
  readonly server: Server
  /** Bridge connections the server accepted; `server.close()` leaves these open, which keeps the bridge alive. */
  readonly connections: Set<Socket>
  readonly directory: string
  /** Transcript messages this process has seen, and the fingerprint of the last one. */
  synced: number
  lastFingerprint: string
  /** Assistant messages this process produced since the last sync, which DSH appends to its transcript. */
  produced: number
  phase: SessionPhase
  /** Events emitted with no stream listening wait here. */
  readonly backlog: CliEvent[]
  /** The DSH tools this process exposes, so a call made without the MCP prefix can be recognised as one of them. */
  readonly toolNames: ReadonlySet<string>
  /** Tool-name corrections the CLI's own rejections queued, sent with the next turn. */
  readonly hints: string[]
  /** Tool calls Claude made through the bridge, by tool_use id, plus calls not yet matched to an id. */
  readonly held: Map<string, HeldCall>
  readonly unmatchedCalls: { readonly name: string; readonly argumentsJson: string; readonly bridgeId: string | number; readonly socket: Socket }[]
  readonly emittedToolUses: { readonly id: string; readonly name: string; argumentsJson: string }[]
}

type CliEvent = { readonly kind: 'stream'; readonly event: StreamEvent } | { readonly kind: 'failed'; readonly message: string } | { readonly kind: 'exited' }

/** Claude Code answers a missing login with "Not logged in · Please run /login", which names a command DSH has no prompt for. */
const actionableFailure = (message: string, configDir: string): string =>
  /not logged in|please run \/login/iu.test(message)
    ? `Claude Code is not signed in for this account. Sign in again from AI Accounts, or run: ${ClaudeAccountModel.claudeLoginHint(configDir)}. Then retry. (${message})`
    : message

const effortFor = (reasoning: SimpleStreamOptions['reasoning']): string | undefined => {
  if (reasoning === undefined) return undefined
  if (reasoning === 'minimal') return 'low'
  return reasoning
}

const userBlocks = (content: string | readonly (TextContent | ImageContent)[]) =>
  !Array.isArray(content)
    ? [{ type: 'text', text: content }]
    : content.map(block =>
        block.type === 'text'
          ? { type: 'text', text: block.text }
          : { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } },
      )

export class ClaudeCliSessions {
  private readonly sessions = new Map<string, Session>()

  constructor(private readonly options: { readonly configDir: (provider: string) => string; readonly executable?: string }) {}

  /** Stream one DSH model step through the conversation's `claude` process. */
  stream(model: Model<string>, context: TranscriptContext, streamOptions: SimpleStreamOptions | undefined): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream()
    const output: AssistantMessage = {
      role: 'assistant',
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.now(),
    }
    const fail = (reason: 'error' | 'aborted', message: string): void => {
      output.stopReason = reason
      output.errorMessage = message
      stream.push({ type: 'error', reason, error: output })
      stream.end(output)
    }
    try {
      const session = this.attach(model, context, streamOptions)
      this.pipe({ session, stream, output, fail, signal: streamOptions?.signal })
    } catch (error) {
      fail('error', `Claude Code CLI: ${error instanceof Error ? error.message : String(error)}`)
    }
    return stream
  }

  /** The number of live `claude` processes, for tests and diagnostics. */
  get processCount(): number {
    return this.sessions.size
  }

  /** A process outlives a step only while it is idle: streaming or holding a tool call is a live Turn. */
  private static settled(session: Session): boolean {
    return session.phase.kind === 'idle'
  }

  private static pendingTools = (session: Session): boolean => session.held.size > 0 || session.unmatchedCalls.length > 0 || session.emittedToolUses.length > 0

  private static stopTimer(phase: SessionPhase): void {
    if (phase.kind === 'idle') clearTimeout(phase.timer)
  }

  private armIdle(session: Session): NodeJS.Timeout {
    const timer = setTimeout(() => this.stopKey(session.key), IDLE_PROCESS_MS)
    timer.unref()
    return timer
  }

  private idleOrAwaiting(session: Session): void {
    session.phase = ClaudeCliSessions.pendingTools(session) ? { kind: 'awaitingTools' } : { kind: 'idle', timer: this.armIdle(session) }
  }

  /** The step ended: the process idles unless it still holds tool calls, which DSH may answer much later. */
  private closeStream(session: Session): void {
    ClaudeCliSessions.stopTimer(session.phase)
    this.idleOrAwaiting(session)
  }

  /** Tool bookkeeping changed outside a step; a running stream owns those transitions while it lasts. */
  private settleTools(session: Session): void {
    if (session.phase.kind !== 'idle' && session.phase.kind !== 'awaitingTools') return
    ClaudeCliSessions.stopTimer(session.phase)
    this.idleOrAwaiting(session)
  }

  private openStream(session: Session, sink: (event: CliEvent) => void): void {
    ClaudeCliSessions.stopTimer(session.phase)
    session.phase = { kind: 'streaming', sink }
  }

  private die(session: Session): void {
    ClaudeCliSessions.stopTimer(session.phase)
    session.phase = { kind: 'dead' }
  }

  dispose(): void {
    for (const session of this.sessions.values()) this.stop(session)
    this.sessions.clear()
  }

  /** The conversation's process, after handing it the transcript messages it has not seen; a new one when they diverged. */
  private attach(model: Model<string>, context: TranscriptContext, streamOptions: SimpleStreamOptions | undefined): Session {
    const messages = context.messages
    const system = getCurrentSystemPrompt(messages)
    const tools = getCurrentTools(messages)
    const effort = effortFor(streamOptions?.reasoning)
    const signature = CliBridge.fingerprint(
      JSON.stringify({ model: model.id, provider: model.provider, system, tools: tools.map(CliBridge.toMcpTool), effort }),
    )
    // Title, compaction and memory requests share the Session id but not its opening, so they get processes of their own.
    const firstUser = messages.find(message => message.role === 'user')
    const firstSystem = messages.find(message => message.role === 'system')
    const key = `${streamOptions?.sessionId ?? ''}:${model.provider}:${CliBridge.fingerprint(JSON.stringify([firstSystem?.content ?? '', firstUser ?? '']))}`
    const existing = this.sessions.get(key)
    if (existing !== undefined && this.continues(existing, signature, messages)) {
      // Map order is recency order for eviction.
      this.sessions.delete(key)
      this.sessions.set(key, existing)
      this.feed(existing, messages)
      return existing
    }
    if (existing !== undefined) this.stopKey(key)
    // The cap is soft: a process that is streaming or holding a tool call is a live Turn, and killing it ends that
    // Turn with exit 143, so only settled processes are evicted, least recently used first.
    for (const candidate of [...this.sessions.values()]) {
      if (this.sessions.size < MAX_PROCESSES) break
      if (ClaudeCliSessions.settled(candidate)) this.stopKey(candidate.key)
    }
    const session = this.spawn({ key, signature, model, system, tools, effort, provider: model.provider })
    this.sessions.set(key, session)
    const conversation = messages.filter(message => message.role !== 'system')
    const pendingStart = CliBridge.trailingUserStart(conversation)
    const pending = conversation.slice(pendingStart).filter(message => message.role === 'user')
    const earlier = conversation.slice(0, pendingStart)
    const opening =
      earlier.length === 0
        ? []
        : [{ type: 'text', text: `The conversation so far, which you are continuing:\n${CliBridge.renderTranscript(earlier)}\n\n${toolNameRules(tools)}` }]
    const blocks =
      pending.length === 0
        ? [...opening, { type: 'text', text: 'Continue from where the conversation stopped.' }]
        : [...opening, ...pending.flatMap(message => userBlocks(message.content))]
    this.send(session, blocks)
    session.synced = messages.length
    session.lastFingerprint = CliBridge.fingerprint(JSON.stringify(messages.at(-1) ?? ''))
    return session
  }

  private continues(session: Session, signature: string, messages: TranscriptContext['messages']): boolean {
    if (session.phase.kind === 'dead' || session.signature !== signature || messages.length < session.synced) return false
    // Between steps nothing asked the CLI for output, so a streamed event waiting here comes from a CLI turn no step
    // owns. Handing it to this step answered the previous request instead of this one, and the process's own history
    // now holds an exchange DSH never saw: a new process replays the transcript instead.
    if (session.backlog.some(event => event.kind === 'stream')) return false
    if (session.synced > 0 && CliBridge.fingerprint(JSON.stringify(messages[session.synced - 1] ?? '')) !== session.lastFingerprint) return false
    let produced = session.produced
    for (const message of messages.slice(session.synced)) {
      if (message.role === 'system') return false
      if (message.role === 'assistant') {
        if (produced === 0) return false
        produced -= 1
      }
    }
    return true
  }

  /**
   * Hand the process what DSH added since the last step, as ONE CLI turn. One stdin line is one request to Claude, so
   * anything sent beside the turn already running gets an answer of its own; only one reply belongs to the step, and
   * the other waited in the backlog and was then shown as the answer to the next prompt, shifting the conversation by
   * one. So every user message of a step goes in one stdin line, and when the step also carries tool results (the
   * running CLI turn waits on them), the user messages ride inside the last tool result instead of a stdin line.
   */
  private feed(session: Session, messages: TranscriptContext['messages']): void {
    const added = messages.slice(session.synced)
    const results = added.filter(message => message.role === 'toolResult')
    const pending = added.filter(message => message.role === 'user')
    if (results.length === 0)
      this.send(
        session,
        pending.flatMap(message => userBlocks(message.content)),
      )
    const arrived =
      results.length === 0 || pending.length === 0
        ? []
        : [
            {
              type: 'text',
              text: '<user_message_during_turn>\nThe user sent the following message while this tool ran. It is from the user, not tool output; take it into account as you continue.',
            },
            ...pending.flatMap(message =>
              CliBridge.toolResultContent(!Array.isArray(message.content) ? [{ type: 'text', text: message.content }] : message.content),
            ),
            { type: 'text', text: '</user_message_during_turn>' },
          ]
    results.forEach((message, index) => {
      const content = CliBridge.toolResultContent(message.content)
      this.answer(session, message.toolCallId, {
        content: index === results.length - 1 ? [...content, ...arrived] : content,
        isError: message.isError,
      })
    })
    session.produced = 0
    session.synced = messages.length
    session.lastFingerprint = CliBridge.fingerprint(JSON.stringify(messages.at(-1) ?? ''))
  }

  private send(session: Session, content: readonly unknown[]): void {
    const blocks = [...content, ...session.hints.splice(0).map(text => ({ type: 'text', text }))]
    if (blocks.length === 0) return
    session.child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: blocks } })}\n`)
  }

  /** The CLI rejected a bare tool name: the next turn tells the model the prefix, so it can recover by itself. */
  private static noteBareName(session: Session, name: string): void {
    if (name.startsWith(MCP_TOOL_PREFIX) || !session.toolNames.has(name)) return
    const hint = `Correction: ${name} is not a tool name in this conversation, so Claude Code answered "No such tool available: ${name}" without running it. Call ${MCP_TOOL_PREFIX}${name}.`
    if (!session.hints.includes(hint)) session.hints.push(hint)
  }

  private answer(session: Session, toolUseId: string, result: { readonly content: readonly unknown[]; readonly isError: boolean }): void {
    const held = session.held.get(toolUseId) ?? {}
    held.result = result
    session.held.set(toolUseId, held)
    this.release(session, toolUseId)
    this.settleTools(session)
  }

  private release(session: Session, toolUseId: string): void {
    const held = session.held.get(toolUseId)
    if (held?.result === undefined || held.socket === undefined || held.bridgeId === undefined) return
    held.socket.write(`${JSON.stringify({ id: held.bridgeId, content: held.result.content, isError: held.result.isError })}\n`)
    session.held.delete(toolUseId)
  }

  /** A call from the bridge carries no tool_use id; it belongs to the first emitted tool use with the same name and input. */
  private matchCall(
    session: Session,
    call: { readonly name: string; readonly argumentsJson: string; readonly bridgeId: string | number; readonly socket: Socket },
  ): void {
    const index = session.emittedToolUses.findIndex(use => use.name === call.name && use.argumentsJson === call.argumentsJson)
    const fallback = index === -1 ? session.emittedToolUses.findIndex(use => use.name === call.name) : index
    if (fallback === -1) {
      session.unmatchedCalls.push(call)
      return
    }
    const [use] = session.emittedToolUses.splice(fallback, 1)
    if (use === undefined) return
    const held = session.held.get(use.id) ?? {}
    held.bridgeId = call.bridgeId
    held.socket = call.socket
    session.held.set(use.id, held)
    this.release(session, use.id)
    this.settleTools(session)
  }

  private spawn(input: {
    readonly key: string
    readonly signature: string
    readonly model: Model<string>
    readonly system: string
    readonly tools: readonly Tool[]
    readonly effort: string | undefined
    readonly provider: string
  }): Session {
    // An empty working directory keeps project CLAUDE.md files and settings out of DSH's conversation.
    const directory = mkdtempSync(join(tmpdir(), 'dsh-claude-cli-'))
    // Windows has no Unix domain socket files; Node serves the same stream API on a named pipe.
    // Pipe names are machine-wide, so the name is random: another local user cannot claim it first.
    const socketPath =
      process.platform === 'win32' ? `\\\\.\\pipe\\${basename(directory)}-${randomBytes(12).toString('hex')}-bridge` : join(directory, 'bridge.sock')
    writeFileSync(join(directory, 'tools.json'), JSON.stringify(input.tools.map(CliBridge.toMcpTool)))
    writeFileSync(join(directory, 'system.md'), `${input.system}\n\n${toolNameRules(input.tools)}`)
    writeFileSync(
      join(directory, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          [MCP_SERVER_NAME]: {
            type: 'stdio',
            command: process.execPath,
            args: ['--input-type=module', '-e', MCP_BRIDGE_SOURCE, join(directory, 'tools.json'), socketPath],
          },
        },
      }),
    )
    const configDir = this.options.configDir(input.provider)
    const environment = ClaudeAccountModel.cliEnvironment({ environment: { ...process.env, MCP_TOOL_TIMEOUT: String(MCP_TOOL_TIMEOUT_MS) }, configDir })
    // The CLI prefers an API key from the environment over its login, which would bill the API organization instead.
    delete environment['ANTHROPIC_API_KEY']
    delete environment['ANTHROPIC_AUTH_TOKEN']
    // Without a label `claude -p` reports `sdk-cli`, which drains the 5-hour window ~1.8x faster per token (anthropics/claude-code#97074).
    environment['CLAUDE_CODE_ENTRYPOINT'] = 'dsh'
    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--verbose',
      '--model',
      input.model.id,
      '--system-prompt-file',
      join(directory, 'system.md'),
      '--tools',
      '',
      '--strict-mcp-config',
      '--mcp-config',
      join(directory, 'mcp.json'),
      '--permission-mode',
      'bypassPermissions',
      '--no-session-persistence',
      '--setting-sources',
      '',
      ...(input.effort === undefined ? [] : ['--effort', input.effort]),
    ]
    const child = spawn(this.options.executable ?? 'claude', args, { cwd: directory, env: environment, stdio: ['pipe', 'pipe', 'pipe'] })
    const session: Session = {
      key: input.key,
      signature: input.signature,
      child,
      server: createServer(),
      connections: new Set(),
      directory,
      synced: 0,
      lastFingerprint: '',
      produced: 0,
      backlog: [],
      toolNames: new Set(input.tools.map(tool => tool.name)),
      hints: [],
      held: new Map(),
      unmatchedCalls: [],
      emittedToolUses: [],
      phase: { kind: 'starting' },
    }
    session.server.on('connection', socket => {
      session.connections.add(socket)
      socket.once('close', () => session.connections.delete(socket))
      socket.on('error', () => undefined)
      socket.setEncoding('utf8')
      let buffer = ''
      socket.on('data', (chunk: string) => {
        buffer += chunk
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const parsed = CliBridge.decodeJsonLine(bridgeCallSchema, buffer.slice(0, newline))
          buffer = buffer.slice(newline + 1)
          if (parsed._tag === 'Success')
            this.matchCall(session, {
              name: parsed.success.name,
              argumentsJson: JSON.stringify(parsed.success.arguments),
              bridgeId: parsed.success.id,
              socket,
            })
          newline = buffer.indexOf('\n')
        }
      })
    })
    session.server.listen(socketPath)
    const emit = (event: CliEvent): void => {
      if (session.phase.kind === 'streaming') session.phase.sink(event)
      else session.backlog.push(event)
    }
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-2_000)
    })
    createInterface({ input: child.stdout }).on('line', line => {
      if (line.trim() === '') return
      const parsed = CliBridge.decodeJsonLine(cliLineSchema, line)
      if (parsed._tag !== 'Success') return
      const value = parsed.success
      if (value.type === 'stream_event' && 'event' in value) {
        const event = AiAccountsSchema.decodeResult(streamEventSchema, value.event)
        if (event._tag === 'Success') emit({ kind: 'stream', event: event.success })
        return
      }
      if (value.type === 'user' && 'message' in value) {
        for (const name of rejectedToolNames(value.message.content)) ClaudeCliSessions.noteBareName(session, name)
        return
      }
      if (value.type === 'result' && 'is_error' in value && value.is_error === true)
        emit({ kind: 'failed', message: actionableFailure(value.result ?? `Claude Code ended the turn with ${value.subtype ?? 'an error'}`, configDir) })
    })
    child.on('exit', code => {
      this.die(session)
      if (code !== 0 && code !== null)
        emit({ kind: 'failed', message: `claude exited with ${String(code)}${stderr.trim() === '' ? '' : `: ${stderr.trim()}`}` })
      emit({ kind: 'exited' })
      this.cleanup(session)
    })
    child.on('error', error => {
      this.die(session)
      emit({ kind: 'failed', message: `could not start claude: ${error.message}` })
      this.cleanup(session)
    })
    // A write after the process exited fails with EPIPE; the exit handler already reports the failure.
    child.stdin.on('error', () => undefined)
    session.server.on('error', error => {
      this.die(session)
      emit({ kind: 'failed', message: `could not open the Claude tool bridge: ${error.message}` })
      this.cleanup(session)
    })
    return session
  }

  /** Forward one process's events into one DSH step until its assistant message ends. */
  private pipe(input: {
    readonly session: Session
    readonly stream: AssistantMessageEventStream
    readonly output: AssistantMessage
    readonly fail: (reason: 'error' | 'aborted', message: string) => void
    readonly signal: AbortSignal | undefined
  }): void {
    const { session, stream, output, fail } = input
    const open = new Map<number, { readonly kind: 'text' | 'thinking' | 'toolCall'; readonly contentIndex: number; json: string }>()
    let started = false
    let finished = false
    // Tool uses of the current CLI message: DSH runs only the ones the CLI exposed (mcp__dsh__*). A bare name is one
    // the CLI rejects itself ("No such tool available") without calling the bridge; running it here too executed the
    // tool while the model saw an error, so its retry ran it a second time (duplicate threads).
    let runnableUses = 0
    let rejectedUses = 0
    const finish = (): void => {
      finished = true
      input.signal?.removeEventListener('abort', onAbort)
      this.closeStream(session)
    }
    const onAbort = (): void => {
      if (finished) return
      finish()
      // An interrupted process cannot be told which partial message DSH kept; the next step replays into a new one.
      this.stopKey(session.key)
      fail('aborted', 'Request was aborted')
    }
    input.signal?.addEventListener('abort', onAbort)
    const begin = (): void => {
      if (started) return
      started = true
      stream.push({ type: 'start', partial: output })
    }
    const handle = (cliEvent: CliEvent): void => {
      if (finished) return
      if (cliEvent.kind === 'failed') {
        finish()
        fail('error', cliEvent.message)
        return
      }
      if (cliEvent.kind === 'exited') {
        finish()
        fail('error', 'claude exited before the step finished')
        return
      }
      const event = cliEvent.event
      switch (event.type) {
        case 'message_start':
          begin()
          runnableUses = 0
          rejectedUses = 0
          return
        case 'content_block_start': {
          begin()
          const block = event.content_block
          if (block.type === 'text') {
            const contentIndex = output.content.push({ type: 'text', text: '' }) - 1
            open.set(event.index, { kind: 'text', contentIndex, json: '' })
            stream.push({ type: 'text_start', contentIndex, partial: output })
          }
          if (block.type === 'thinking') {
            const contentIndex = output.content.push({ type: 'thinking', thinking: '' }) - 1
            open.set(event.index, { kind: 'thinking', contentIndex, json: '' })
            stream.push({ type: 'thinking_start', contentIndex, partial: output })
          }
          if (block.type === 'tool_use') {
            if (!block.name.startsWith(MCP_TOOL_PREFIX)) {
              rejectedUses += 1
              ClaudeCliSessions.noteBareName(session, block.name)
              return
            }
            runnableUses += 1
            const name = block.name.slice(MCP_TOOL_PREFIX.length)
            const contentIndex = output.content.push({ type: 'toolCall', id: block.id, name, arguments: {} }) - 1
            open.set(event.index, { kind: 'toolCall', contentIndex, json: '' })
            stream.push({ type: 'toolcall_start', contentIndex, partial: output })
          }
          return
        }
        case 'content_block_delta': {
          const block = open.get(event.index)
          const target = block === undefined ? undefined : output.content[block.contentIndex]
          if (block === undefined || target === undefined) return
          if (event.delta.type === 'text_delta' && target.type === 'text') {
            target.text += event.delta.text
            stream.push({ type: 'text_delta', contentIndex: block.contentIndex, delta: event.delta.text, partial: output })
          }
          if (event.delta.type === 'thinking_delta' && target.type === 'thinking') {
            target.thinking += event.delta.thinking
            stream.push({ type: 'thinking_delta', contentIndex: block.contentIndex, delta: event.delta.thinking, partial: output })
          }
          if (event.delta.type === 'input_json_delta' && target.type === 'toolCall') {
            block.json += event.delta.partial_json
            stream.push({ type: 'toolcall_delta', contentIndex: block.contentIndex, delta: event.delta.partial_json, partial: output })
          }
          return
        }
        case 'content_block_stop': {
          const block = open.get(event.index)
          const target = block === undefined ? undefined : output.content[block.contentIndex]
          open.delete(event.index)
          if (block === undefined || target === undefined) return
          if (target.type === 'text') stream.push({ type: 'text_end', contentIndex: block.contentIndex, content: target.text, partial: output })
          if (target.type === 'thinking') stream.push({ type: 'thinking_end', contentIndex: block.contentIndex, content: target.thinking, partial: output })
          if (target.type === 'toolCall') {
            const parsed = CliBridge.decodeJsonLine(toolInputSchema, block.json === '' ? '{}' : block.json)
            target.arguments = parsed._tag === 'Success' ? parsed.success : {}
            session.emittedToolUses.push({ id: target.id, name: target.name, argumentsJson: JSON.stringify(target.arguments) })
            const pending = session.unmatchedCalls.splice(0)
            for (const call of pending) this.matchCall(session, call)
            stream.push({ type: 'toolcall_end', contentIndex: block.contentIndex, toolCall: target, partial: output })
          }
          return
        }
        case 'message_delta': {
          const usage = event.usage
          if (usage !== undefined) {
            const cacheRead = usage.cache_read_input_tokens ?? output.usage.cacheRead
            const cacheWrite = usage.cache_creation_input_tokens ?? output.usage.cacheWrite
            const inputTokens = usage.input_tokens ?? output.usage.input
            const outputTokens = usage.output_tokens ?? output.usage.output
            output.usage = {
              ...output.usage,
              input: inputTokens,
              output: outputTokens,
              cacheRead,
              cacheWrite,
              totalTokens: inputTokens + outputTokens + cacheRead + cacheWrite,
            }
          }
          const reason = event.delta.stop_reason
          if (reason === 'tool_use') output.stopReason = 'toolUse'
          else if (reason === 'max_tokens') output.stopReason = 'length'
          else output.stopReason = 'stop'
          if (reason !== null && reason !== undefined) output.rawStopReason = reason
          return
        }
        case 'message_stop':
          // Every tool use of this message was rejected by the CLI, which answers them and asks the model again: the
          // step continues with that next message instead of ending on calls DSH must not run.
          if (rejectedUses > 0 && runnableUses === 0) {
            output.stopReason = 'stop'
            delete output.rawStopReason
            return
          }
          finish()
          session.produced += 1
          stream.push({
            type: 'done',
            reason: output.stopReason === 'toolUse' ? 'toolUse' : output.stopReason === 'length' ? 'length' : 'stop',
            message: output,
          })
          stream.end(output)
          return
        default:
          return
      }
    }
    this.openStream(session, handle)
    for (const event of session.backlog.splice(0)) handle(event)
  }

  private stopKey(key: string): void {
    const session = this.sessions.get(key)
    if (session === undefined) return
    this.sessions.delete(key)
    this.stop(session)
  }

  private stop(session: Session): void {
    this.die(session)
    if (session.child.exitCode === null) session.child.kill()
    this.cleanup(session)
  }

  private cleanup(session: Session): void {
    session.server.close()
    // Ending the accepted connections lets the bridge helper exit instead of outliving its claude process.
    for (const socket of session.connections) socket.destroy()
    session.connections.clear()
    if (this.sessions.get(session.key) === session) this.sessions.delete(session.key)
    if (process.platform !== 'win32') {
      rmSync(session.directory, { recursive: true, force: true })
      return
    }
    // Cleanup runs synchronously in abort and exit handlers, right after kill(). On Windows the folder stays locked
    // until claude and its bridge (whose working directory it is) have exited, and a synchronous retry would block the
    // Host for seconds, so the removal retries in the background; it runs again on exit, and a temp folder that still
    // cannot go is left to the OS instead of throwing out of an abort handler, which would end the Host.
    void fsPromises.rm(session.directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined)
  }
}

/** Placeholder credential for pi-ai: the CLI authenticates with its own login, so the route never sends an HTTP token. */
export const CLAUDE_CLI_TOKEN = 'claude-code-cli-login'
