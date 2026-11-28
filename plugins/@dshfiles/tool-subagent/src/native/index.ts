/**
 * Model-facing delegation through one configured `ctx.subagents` provider.
 * Provider lifecycle controls tool registration and context-sensitive schema
 * wording. Every delegation starts a managed activation and returns its child
 * id; the subagent runtime owns result delivery and resource cleanup.
 * @module @deepseek-ai/dsh-tool-subagent
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { AgentOptions } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { randomUUID } from 'node:crypto'
import {
  assertSubagentMaxDepth,
  delegationDepthOf,
  parentAgentOptionsForDelegation,
} from '@deepseek-ai/dsh-subagent'
import type { SubagentProvider } from '@deepseek-ai/dsh-subagent'
import {
  hasConfiguredLlmSelection,
  hasDelegationModelRequest,
  preflightChildLlmRoute,
  requestedAgentOptions,
} from './model-selection.ts'
import type { DelegationModelRequest } from './model-selection.ts'
import { registerListSubagentModels } from './list-models.ts'
import { SubagentPresetSelection, type PresetSelectionConfig, type PresetSelectionRequest } from './preset-selection.ts'
import type {} from './model-selection-settings.ts'
import type {} from '../agent-resolver.ts'
import { AGENT_PARAMETER_DESCRIPTION, agentPrompt, agentRouteOptions, selectSubagentAgent } from './agent-selection.ts'
import { ChildTurnGuard, type ChildTurnGuardRow } from '../child-turn-guard.ts'
import { installChildTurnGuard } from '../child-turn-guard-host.ts'
import { awaitSpawnAdmission, DEFAULT_SPAWN_ADMISSION, resolveSpawnAdmission, type SpawnAdmissionRow } from '../spawn-admission.ts'
import { DEFAULT_FD_WATCHDOG, type FdWatchdogRow } from '../fd-watchdog.ts'
import { installFdWatchdog } from '../fd-watchdog-host.ts'
import {
  followedSubagentModelSelectionProjectionDefinition,
  followingSubagentModelSelection,
  subagentModelSelectionPolicy,
} from './model-selection-state.ts'

export const name = 'tool-subagent'
export const inject = ['tools', 'subagents', 'systemPrompt', 'sessionProjections', 'agents']

// Definition identity keeps shared guidance scoped to the actual visible tools,
// including scoped overrides and independently loaded tool registries.
const delegationTools = new Set<ToolDefinition>()

/** Config: which registered provider this tool delegates to, plus child defaults. */
export interface Config extends PresetSelectionConfig {
  /** The `ctx.subagents` provider name to start runs on (e.g. `spawn`, `acp`). */
  provider: string
  /**
   * Model-facing tool name (default `subagent`). Each loaded instance must use
   * a distinct name.
   */
  toolName?: string
  /**
   * Expose optional child `provider`, `model`, and `reasoning_effort` fields.
   * Requires provider `agentOptions` support. Execution enforces the Session
   * policy, or restricts explicit selection to the current parent route.
   */
  modelSelection?: boolean
  /**
   * Register the shared `list_subagent_models` tool for this scope.
   * Enable on only one instance per scope; defaults to false and does not
   * enable model selection. Discovery is removed when this instance unloads.
   */
  modelDiscovery?: boolean
  /**
   * Agent options applied to every child; omitted fields use child-loop defaults.
   */
  agentOptions?: AgentOptions
  /**
   * Maximum child depth: a non-negative safe integer (`0` forbids delegation),
   * or `'provider-managed'` to send no cap. A numeric cap
   * requires the provider's `depthLimit` capability (mount fails loud
   * otherwise). The provider checks the calling agent's current depth at every
   * start; the tool remains model-visible so runtime policy owns rejection.
   * `'provider-managed'` is for an out-of-process provider whose recursion
   * budget belongs to the child runtime or its own deployment. Omission reads
   * the current Host subagent depth setting (default `1`) at each delegation.
   */
  maxDepth?: number | 'provider-managed'
  /**
   * Keep a delegated child working when its completed turn hands the task back
   * ("no implementation yet, please reassign") instead of implementing it. A
   * closing text matching `handBackPatterns` is resumed whatever the tool count,
   * unless that turn already changed files or committed (`fileChangeTools`, or a
   * `jj describe`/`jj commit` in a shell call); `minToolCalls` only resumes a turn
   * that quit with no closing text at all. At most `maxResumes` continuing
   * messages are steered, then the parent is told. `enabled: false` is the off
   * switch.
   */
  childTurnGuard?: ChildTurnGuardRow
  /**
   * Read the host before every child start and hold it while the host is over a
   * descriptor or load limit (default on: 60 % of the open-file ceiling, or load
   * above 3 × the CPU count, re-read every 2 s for up to 120 s). A held start
   * names its reason in the tool result; a host that never recovers fails the
   * delegation with the settings to change. Nothing is killed. `enabled: false`
   * is the off switch.
   */
  spawnAdmission?: SpawnAdmissionRow
  /**
   * Watch this host's open files every 30 s and, above 70 % of the ceiling, post
   * one notice per pressure episode to the user's own threads: the count, the
   * percentage, and the top holder processes (pid, name, count, cwd). It never
   * kills anything. `wake` (default false) starts a turn in an idle thread, which
   * costs a model call; without it the notice waits for the thread's next turn.
   * Only the canonical `subagent` row installs it.
   */
  fdWatchdog?: FdWatchdogRow
}

export const Config: z<Config> = z.object({
  provider: z.string().required(),
  toolName: z.string().default('subagent'),
  modelSelection: z.boolean().default(false),
  modelDiscovery: z.boolean().default(false),
  // Prevent Schemastery from materializing omitted agentOptions as `{}`.
  agentOptions: z.object({
    provider: z.string(),
    model: z.string(),
    reasoningEffort: z.string().min(1) as z<ReturnType<typeof ReasoningEffortId> | undefined>,
    maxTokens: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  }).default(undefined as unknown as {
    provider: string
    model: string
    reasoningEffort: ReturnType<typeof ReasoningEffortId>
    maxTokens: number
  }),
  agentPreset: z.string().min(1),
  allowedAgentPresets: (z.array(z.string().min(1)).min(1) as z<string[] | undefined>).default(undefined),
  maxDepth: z.union([z.natural().max(Number.MAX_SAFE_INTEGER), z.const('provider-managed' as const)]),
  // Omitted fields keep the guard's own defaults; Schemastery would otherwise
  // materialize an omitted pattern list as `[]`, which reads as "match nothing".
  childTurnGuard: z.object({
    enabled: z.boolean().default(ChildTurnGuard.DEFAULT.enabled),
    minToolCalls: z.natural().max(Number.MAX_SAFE_INTEGER).default(ChildTurnGuard.DEFAULT.minToolCalls),
    maxResumes: z.natural().max(Number.MAX_SAFE_INTEGER).default(ChildTurnGuard.DEFAULT.maxResumes),
    handBackPatterns: z.array(z.string()).default(undefined as unknown as string[]),
    fileChangeTools: z.array(z.string().min(1)).min(1).default(undefined as unknown as string[]),
    resumeMessage: z.string().min(1).default(ChildTurnGuard.DEFAULT.resumeMessage),
  }).default(undefined as unknown as ChildTurnGuardRow),
  // Omitted fields keep the admission defaults; Schemastery would otherwise
  // materialize an omitted row as zeros, which reads as "hold every start".
  spawnAdmission: z.object({
    enabled: z.boolean().default(DEFAULT_SPAWN_ADMISSION.enabled),
    maxOpenFileRatio: z.number().min(0.05).max(0.95).default(DEFAULT_SPAWN_ADMISSION.maxOpenFileRatio),
    maxLoadPerCore: z.number().min(1).max(64).default(DEFAULT_SPAWN_ADMISSION.maxLoadPerCore),
    pollIntervalMs: z.natural().min(100).max(60_000).default(DEFAULT_SPAWN_ADMISSION.pollIntervalMs),
    timeoutMs: z.natural().max(3_600_000).default(DEFAULT_SPAWN_ADMISSION.timeoutMs),
  }).default(undefined as unknown as SpawnAdmissionRow),
  fdWatchdog: z.object({
    enabled: z.boolean().default(DEFAULT_FD_WATCHDOG.enabled),
    intervalMs: z.natural().min(5_000).max(3_600_000).default(DEFAULT_FD_WATCHDOG.intervalMs),
    notifyRatio: z.number().min(0.1).max(0.99).default(DEFAULT_FD_WATCHDOG.notifyRatio),
    topProcesses: z.natural().min(1).max(20).default(DEFAULT_FD_WATCHDOG.topProcesses),
    wake: z.boolean().default(DEFAULT_FD_WATCHDOG.wake),
  }).default(undefined as unknown as FdWatchdogRow),
})

/**
 * Model-facing wording from the provider's conversation-history descriptor
 * ({@link SubagentProvider.inheritsParentContext}).
 * A fresh child needs a standalone prompt; a forked child already sees the
 * conversation's completed turns — telling the model to restate everything
 * (or, worse, that the child "does not see this conversation") would be false
 * for a fork.
 * @param inheritsConversation - whether the child's conversation is seeded
 *   with the parent's completed turns; this says nothing about tool, service,
 *   scope, or authority inheritance.
 * @returns the tool `description` and the `prompt` parameter description.
 */
function providerWording(inheritsConversation: boolean): { description: string; promptDescription: string } {
  if (inheritsConversation) {
    return {
      description:
        'Delegate a task to a subagent that inherits this conversation: a child agent seeded with all '
        + 'completed turns so far (it does not see the current in-flight turn). Use this when the subtask '
        + 'builds on this conversation\'s context — a follow-up analysis, '
        + 'a review, a continuation — without consuming this conversation\'s context for the work itself. '
        + 'You receive its result, not its intermediate steps.',
      promptDescription:
        'The task for the subagent. It already sees this conversation\'s completed turns, so build on them '
        + 'freely and state only what is new.',
    }
  }
  return {
    description:
      'Delegate a self-contained task to a subagent (a separate agent that works in its own context) '
      + 'to offload focused, independent work — research, a scoped '
      + 'implementation, an analysis — so it does not consume this conversation\'s context. The subagent '
      + 'returns its result, not its intermediate steps.',
    promptDescription:
      'The complete, self-contained task for the subagent. It does not share this '
      + 'conversation\'s context, so include everything it needs.',
  }
}

/**
 * Install one delegation-tool composition.
 * The owning composition shares its registrations across Agents; child startup resolves the selected preset.
 * @param ctx - Context that owns the registrations.
 * @param config - delegation-tool configuration.
 * @returns when the plugin is ready.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  for (const field of ['persona', 'toolFilter']) {
    if (Object.hasOwn(config, field)) {
      throw new Error(`tool-subagent: ${field} is no longer supported; configure persona and tool plugins in an Agent Preset and select it with agentPreset (spawn only)`)
    }
  }
  const presets = new SubagentPresetSelection(config)
  if (presets.configured && ctx.get('agentPresets') === undefined) {
    throw new Error('tool-subagent: agent preset selection requires the agent-presets service')
  }
  // Direct apply() bypasses Schemastery's numeric constraints. A direct-apply
  // omission stays capless (the schema default only runs through the loader).
  if (config.maxDepth !== 'provider-managed') assertSubagentMaxDepth(config.maxDepth)
  const toolName = config.toolName ?? 'subagent'

  const modelSelectionEnabled = config.modelSelection === true
  // dshfiles delta: policy reads follow the live `subagentModelSelection` setting while it is enabled.
  const subagentModelSelectionProjectionHandle = followingSubagentModelSelection(
    await ctx.sessionProjections.register(followedSubagentModelSelectionProjectionDefinition),
    () => ctx.get('subagentModelSelection'),
  )

  const assertSubagentProviderConfiguration = (subagentProvider: SubagentProvider): void => {
    presets.assertProvider(subagentProvider)
    if (ctx.subagents.resolveMaxDepth(config.maxDepth) !== undefined && !subagentProvider.capabilities.depthLimit) {
      throw new Error(
        `tool-subagent: provider "${subagentProvider.name}" cannot enforce maxDepth (no depthLimit capability) — `
        + 'set maxDepth: \'provider-managed\' to leave the recursion budget to the provider',
      )
    }
    if (config.agentOptions !== undefined && !subagentProvider.capabilities.agentOptions) {
      throw new Error(
        `tool-subagent: provider "${subagentProvider.name}" does not support child agentOptions`,
      )
    }
    if (modelSelectionEnabled && !subagentProvider.capabilities.agentOptions) {
      throw new Error(
        `tool-subagent: provider "${subagentProvider.name}" does not support child model selection`,
      )
    }
  }

  // Validate provider-owned config outside the optional LLM binding so an
  // invalid provider always rejects its registration or this plugin's load.
  ctx.on('subagent/provider-added', (subagentProvider) => {
    if (subagentProvider.name === config.provider) assertSubagentProviderConfiguration(subagentProvider)
  })
  const initialProvider = ctx.subagents.getProvider(config.provider)
  if (initialProvider !== undefined) assertSubagentProviderConfiguration(initialProvider)

  if (config.modelDiscovery === true) registerListSubagentModels(ctx, subagentModelSelectionProjectionHandle)

  // Load order and HMR replacement can change provider availability while
  // this fiber remains active.
  let mounted: { subagentProvider: SubagentProvider; definition: ToolDefinition; disposeTool: () => void } | undefined
  const mount = (subagentProvider: SubagentProvider): void => {
    assertSubagentProviderConfiguration(subagentProvider)
    const wording = providerWording(subagentProvider.inheritsParentContext)
    const providerRouteDefaults = subagentProvider.agentRouteDefaults
    const selectionDescription = providerRouteDefaults !== undefined
      ? ' Omit `provider`, `model`, and `reasoning_effort` to use child defaults, falling back to this backend\'s route defaults.'
      : ' Omit `provider`, `model`, and `reasoning_effort` to use child defaults, falling back to compatible parent values.'
    const definition = defineTool({
      name: toolName,
      description: wording.description
        + ' This tool starts an independently managed subagent and immediately returns its name. If you are still online when it finishes, the runtime automatically delivers its completion notice. The notice includes the final answer unless the child sent you a message just before finishing.'
        + (subagentProvider.prepareContinuable !== undefined
          ? ' Use `send_message` to steer it while running or continue its conversation after it finishes.'
          : ' This backend does not accept follow-up messages.')
        + (modelSelectionEnabled ? selectionDescription : '')
        + (modelSelectionEnabled && subagentProvider.inheritsParentContext
          ? ' Changing the route can prevent provider-side reuse of the inherited conversation prefix.'
          : ''),
      parameters: {
        cwd: {
          type: 'string',
          description: 'Initial child working directory. Relative paths use your current directory; omitted inherits it. Later directory changes in either agent are independent.',
        },
        description: {
          type: 'string',
          required: true,
          description: 'A short (3-5 word) description of the delegated task, for display. '
            + "Use the language of the user's current request.",
        },
        name: {
          type: 'string',
          description: 'Optional short name for the subagent, unique among the subagents you create: lower-case letters, '
            + 'digits, and hyphens, starting with a letter, at most 32 characters; lead is reserved for the root agent. Omitted names default to agent-1, agent-2, and so on.',
        },
        prompt: {
          type: 'string',
          required: true,
          description: wording.promptDescription,
        },
        // dshfiles delta: a fresh child may start as a configured agent; a fork always runs as the parent's agent.
        ...subagentProvider.inheritsParentContext ? {} : {
          agent: {
            type: 'string' as const,
            description: AGENT_PARAMETER_DESCRIPTION,
          },
        },
        ...presets.choices === undefined ? {} : {
          agent_preset: {
            type: 'string' as const,
            enum: [...presets.choices],
            description: presets.description,
          },
        },
        ...modelSelectionEnabled ? {
          provider: {
            type: 'string' as const,
            description: 'Child LLM provider id; requires `model`.',
          },
          model: {
            type: 'string' as const,
            description: 'Model id within that provider; requires `provider`.',
          },
          reasoning_effort: {
            type: 'string' as const,
            description: 'Reasoning effort id; requires `provider` and `model`. Omit to use the selected model\'s default, even when it matches the parent or configured route.',
          },
        } : {},
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', required: true, const: 'activation' },
            name: { type: 'string', required: true },
            held: { type: 'string' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.held === undefined ? `started subagent ${value.name}` : `started subagent ${value.name} after holding it: ${value.held}`,
        }],
        presentationMeta: (_args, value) => ({ kind: value.kind, name: value.name }),
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const parent = exec.agent
        if (!parent) {
          // Non-agent callers provide no parent for delegation ownership.
          throw new Error('subagent tool requires a calling agent (exec.agent was undefined)')
        }

        // dshfiles delta: the agent decides the child's route, preset, preamble and recorded thread agent.
        const chosenAgent = selectSubagentAgent({
          requested: (args as { agent?: unknown }).agent,
          resolver: ctx.get('dshfilesSubagentAgents'),
          parent,
          provider: subagentProvider,
          toolName,
        })
        const routes = subagentModelSelectionPolicy(subagentModelSelectionProjectionHandle, parent.session)
        const modelSelectionPolicy = routes === undefined ? undefined : { routes }
        const presetRequest = args as PresetSelectionRequest
        // An explicit agent_preset wins over the agent's preset, which wins over the configured default.
        const agentPreset = presetRequest.agent_preset === undefined && chosenAgent !== undefined && chosenAgent.preset !== null
          ? chosenAgent.preset
          : presets.resolve(presetRequest)
        const modelRequest = args as DelegationModelRequest
        const parentOptions = parentAgentOptionsForDelegation(parent)
        // Explicit provider/model in the call win (and stay under the Session policy); else the agent's route, which
        // the user configured, is admitted without the policy.
        const routeAgent = chosenAgent !== undefined && chosenAgent.route !== null && !hasDelegationModelRequest(modelRequest)
          ? chosenAgent
          : undefined
        const agentRoute = routeAgent !== undefined
        const baseAgentOptions = routeAgent === undefined ? config.agentOptions : agentRouteOptions(config.agentOptions, routeAgent)
        const requiresRoutePreflight = hasDelegationModelRequest(modelRequest)
          || hasConfiguredLlmSelection(baseAgentOptions)
        const configuredChildAgentOptions = requiresRoutePreflight && providerRouteDefaults !== undefined
          ? { ...providerRouteDefaults, ...baseAgentOptions }
          : baseAgentOptions
        const requestedChildAgentOptions = requestedAgentOptions(
          configuredChildAgentOptions,
          modelRequest,
          modelSelectionEnabled,
          modelSelectionPolicy,
          parentOptions,
        )
        if (requiresRoutePreflight) {
          const llm = ctx.get('llm')
          if (llm === undefined) {
            throw new Error('cannot resolve the selected child LLM route because the `llm` service is unavailable')
          }
          const inheritParentReasoningEffort = providerRouteDefaults === undefined && !hasDelegationModelRequest(modelRequest) && !agentRoute
          await preflightChildLlmRoute(
            llm,
            parentOptions,
            requestedChildAgentOptions,
            exec.signal,
            inheritParentReasoningEffort,
          )
          if (ctx.subagents.getProvider(config.provider) !== subagentProvider) {
            throw new Error(`subagent provider "${config.provider}" changed while resolving the child LLM route; retry the delegation`)
          }
        }
        exec.signal.throwIfAborted()
        const maxDepth = ctx.subagents.resolveMaxDepth(config.maxDepth)
        const request = {
          ...args.cwd === undefined ? {} : { cwd: args.cwd },
          prompt: [{ type: 'text', text: agentPrompt(chosenAgent, args.prompt) }] as ContentBlock[],
          parent,
          ...agentPreset === undefined ? {} : { agentPreset },
          ...requestedChildAgentOptions !== undefined ? { agentOptions: requestedChildAgentOptions } : {},
          ...maxDepth !== undefined ? { maxDepth } : {},
        }

        // Host admission: a child start adds a whole agent's work to a host that may be out of descriptors.
        const held = await awaitSpawnAdmission({ row: resolveSpawnAdmission(config.spawnAdmission), signal: exec.signal })
        if (held.waitedMs > 0) {
          ctx.logger.info(`subagent: held the start for ${String(held.waitedMs)} ms — ${held.reason ?? 'the host was over its limit'}`)
        }

        // The child's agent is recorded under a reserved id before the child exists, so its first request already
        // gets that agent's tools.
        const childId = chosenAgent === undefined ? undefined : SessionId(randomUUID())
        if (chosenAgent !== undefined && childId !== undefined) {
          await chosenAgent.record(childId)
          exec.signal.throwIfAborted()
        }
        const started = await ctx.subagents.startActivation({
          provider: config.provider,
          ...childId === undefined ? {} : { childId },
          label: args.description,
          ...args.name === undefined ? {} : { name: args.name },
          ...request,
          signal: exec.signal,
          delivery: 'parent',
        })
        return {
          kind: 'activation' as const,
          name: started.name,
          ...held.waitedMs === 0 ? {} : { held: `${String(Math.round(held.waitedMs / 1_000))}s — ${held.reason ?? 'the host was over its limit'}` },
        }
      },
    })
    const disposeTool = ctx.effect(() => {
      const unregister = ctx.tools.register(definition)
      delegationTools.add(definition)
      return () => {
        delegationTools.delete(definition)
        unregister()
      }
    })
    // oxlint-disable-next-line typescript/no-misused-promises -- Tool and guidance disposal are synchronous.
    mounted = { subagentProvider, definition, disposeTool }
  }

  // Register listeners before checking presence so no synchronous change is missed.
  ctx.on('subagent/provider-added', (subagentProvider) => {
    if (subagentProvider.name === config.provider && mounted === undefined) mount(subagentProvider)
  })
  ctx.on('subagent/provider-removed', (name) => {
    if (name !== config.provider || mounted === undefined) return
    mounted.disposeTool()
    mounted = undefined
  })
  const present = ctx.subagents.getProvider(config.provider)
  if (present !== undefined) {
    mount(present)
  } else {
    // A backend fiber may activate later; a misspelled provider remains visible in this log.
    ctx.logger.info(`subagent provider "${config.provider}" not registered yet; the "${config.toolName ?? 'subagent'}" tool will register when it appears`)
  }
  ctx.systemPrompt.section({
    name: `tool:${toolName}`,
    order: ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT'),
    text: (context) => {
      if (mounted === undefined) return ''
      const visible = [...delegationTools]
        .filter(tool => ctx.tools.get(tool.name, context.scope) === tool)
        .map(tool => tool.name)
        .sort()
      if (visible[0] !== toolName) return ''
      const names = visible.map(name => `\`${name}\``).join(' or ')
      return `Start independent delegations with ${names} together in one assistant message and continue useful work while they run. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.\n\nBash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.`
    },
  })
  ctx.systemPrompt.context({
    name: `tool:${toolName}:depth`,
    order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
    text: (context) => {
      if (context.agent === undefined || mounted === undefined
        || ctx.tools.get(toolName, context.scope) !== mounted.definition) return ''
      const maxDepth = ctx.subagents.resolveMaxDepth(config.maxDepth)
      if (maxDepth === undefined) return ''
      const depth = delegationDepthOf(context.agent)
      if (depth < maxDepth) return ''
      return `Delegation depth for \`${toolName}\`: current ${depth}, maximum ${maxDepth}, remaining levels 0.`
        + ` Do not call \`${toolName}\` at this depth; carry out the work directly.`
    },
  })
  // The guard is one Host policy, not a per-tool option: the canonical `subagent` row owns
  // it, so a sibling row's defaults can never contradict the switch the user set here.
  if ((config.toolName ?? 'subagent') === 'subagent') {
    installChildTurnGuard(ctx, config.childTurnGuard)
    installFdWatchdog(ctx, config.fdWatchdog)
  }
}
