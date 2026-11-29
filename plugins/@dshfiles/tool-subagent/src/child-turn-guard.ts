/**
 * Recover silent delegated-child quits, never judge completion from prose.
 * A nonempty answer belongs to the parent: audits, blockers and approval waits
 * are valid results even when they mention work that was not implemented.
 * @module @dshfiles/tool-subagent/child-turn-guard
 */

/** Config for the paused-child guard, as the plugin row supplies it. */
export interface ChildTurnGuardConfig {
  /** Whether the guard runs at all; `false` is the off switch. */
  readonly enabled?: boolean
  /**
   * A turn with no closing text and fewer calls than this is a silent quit.
   * `0` drops the silent-quit trigger.
   */
  readonly minToolCalls?: number
  /** Continuing messages one child may receive before the parent is told instead. */
  readonly maxResumes?: number
  /**
   * Tool names whose calls change files. A turn with any of them has advanced the
   * task and does not need silent-quit recovery.
   */
  readonly fileChangeTools?: readonly string[]
  /** The message steered into a child that quit without an answer. */
  readonly resumeMessage?: string
}

/**
 * Durable attribution for the guard's own messages. A `runtime-context` source
 * would be superseded by the loop's runtime-context projection before the next
 * request, so the continuing message would never reach the model.
 */
export const CHILD_TURN_GUARD_SOURCE = { kind: 'dshfiles-child-turn-guard' } as const

/** Scope-preserving recovery for a turn that ended without an answer. */
export const DEFAULT_RESUME_MESSAGE =
  'Your turn ended without a closing answer. Complete only the assigned scope, or report the result or blocker to the parent; do not expand a read-only task into implementation.'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dshfiles-child-turn-guard': { readonly kind: 'dshfiles-child-turn-guard' }
  }
}

/** The row shape the Loader validates: a mutable array, so Schemastery's config type matches. */
export interface ChildTurnGuardRow {
  enabled?: boolean
  minToolCalls?: number
  maxResumes?: number
  fileChangeTools?: string[]
  resumeMessage?: string
}

/** A complete, validated policy: every field set and bounded. */
export interface ChildTurnGuardPolicy {
  readonly enabled: boolean
  readonly minToolCalls: number
  readonly maxResumes: number
  readonly fileChangeTools: readonly string[]
  readonly resumeMessage: string
}

/** One `tool/call` a child made in this turn, as the Session event recorded it. */
export interface TurnToolCall {
  readonly name: string
  readonly arguments: string
}

/** One child turn as the guard read it: how much work it did and how it closed. */
export interface TurnObservation {
  readonly toolCalls: number
  /** Calls that changed files in this turn. */
  readonly fileChanges: number
  /** Shell calls that ran `jj describe`/`jj commit` or `git commit` in this turn. */
  readonly commits: number
  readonly closingText: string
}

/** What the guard does with one completed child turn. */
export type GuardVerdict = 'resume' | 'budget-exhausted' | 'worked' | 'not-hand-back'

/** How the tracker tells a turn's file changes and commits from its plain calls. */
export interface TurnWorkRules {
  readonly fileChangeTools: ReadonlySet<string>
  readonly commitCommands: RegExp
}

/** One completed turn, as the wiring asks the guard to judge it. */
export interface GuardVerdictInput {
  readonly policy: ChildTurnGuardPolicy
  readonly observation: TurnObservation | undefined
  readonly resumesUsed: number
}

/** The native tools that write files, including the visible-filesystem editor. */
const DEFAULT_FILE_CHANGE_TOOLS: readonly string[] = ['apply_patch', 'edit', 'write', 'str_replace_editor']

/** Shell tools: a commit is run through one of them, never as a dedicated tool. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'exec_command', 'powershell', 'pwsh', 'run_command', 'sh', 'shell', 'terminal_send', 'zsh'])

/** A shell call that records the turn's work on the repository. */
const COMMIT_COMMANDS = /\b(?:jj\s+(?:describe|commit)|git\s+commit)\b/u

/** The tool name without its namespace: `tool:edit` and `mcp_dsh.edit` both read as `edit`. */
const bareToolName = (name: string): string =>
  name
    .slice(Math.max(name.lastIndexOf('.'), name.lastIndexOf(':')) + 1)
    .trim()
    .toLowerCase()

/**
 * The guard's decision rules, as one policy object: defaults, config merge,
 * hand-back matching, per-call classification and the verdict for one completed
 * child turn.
 */
export class ChildTurnGuard {
  static readonly DEFAULT: ChildTurnGuardPolicy = {
    enabled: true,
    minToolCalls: 3,
    maxResumes: 2,
    fileChangeTools: DEFAULT_FILE_CHANGE_TOOLS,
    resumeMessage: DEFAULT_RESUME_MESSAGE,
  }

  /** Merge a partial row config over the defaults, without trusting any field. */
  static normalize(config: ChildTurnGuardConfig | ChildTurnGuardRow | undefined): ChildTurnGuardPolicy {
    return {
      enabled: config?.enabled ?? ChildTurnGuard.DEFAULT.enabled,
      minToolCalls: ChildTurnGuard.boundedCount(config?.minToolCalls, ChildTurnGuard.DEFAULT.minToolCalls),
      maxResumes: ChildTurnGuard.boundedCount(config?.maxResumes, ChildTurnGuard.DEFAULT.maxResumes),
      fileChangeTools: config?.fileChangeTools ?? ChildTurnGuard.DEFAULT.fileChangeTools,
      resumeMessage: config?.resumeMessage ?? ChildTurnGuard.DEFAULT.resumeMessage,
    }
  }

  /** The rules one tracker needs to tell a turn's work from its plain calls. */
  static workRules(policy: ChildTurnGuardPolicy): TurnWorkRules {
    return {
      fileChangeTools: new Set(policy.fileChangeTools.map(bareToolName)),
      commitCommands: COMMIT_COMMANDS,
    }
  }

  /** Whether one tool call advanced the task, by changing a file or committing. */
  static workKind(call: TurnToolCall, rules: TurnWorkRules): 'file-change' | 'commit' | 'other' {
    const name = bareToolName(call.name)
    if (rules.fileChangeTools.has(name)) return 'file-change'
    if (SHELL_TOOLS.has(name) && rules.commitCommands.test(call.arguments)) return 'commit'
    return 'other'
  }

  /** Only an answerless, low-activity turn can consume recovery budget. */
  static verdict(input: GuardVerdictInput): GuardVerdict {
    const observation = input.observation
    if (observation === undefined) return 'not-hand-back'
    if (observation.fileChanges > 0 || observation.commits > 0) return 'worked'
    const closing = observation.closingText.trim()
    const silentQuit = closing.length === 0 && input.policy.minToolCalls > 0 && observation.toolCalls < input.policy.minToolCalls
    if (!silentQuit) return 'not-hand-back'
    if (input.resumesUsed >= input.policy.maxResumes) return 'budget-exhausted'
    return 'resume'
  }

  /** A bounded non-negative integer from either a config value or its default. */
  private static boundedCount(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : fallback
  }
}

/**
 * Read one turn's work and closing text from the Session events the loop
 * publishes. A steering message continues the same turn, so a resumed child
 * keeps accumulating tool calls and replaces its closing text in this tracker.
 */
export class ChildTurnTracker {
  private turn: number | undefined
  private toolCalls = 0
  private fileChanges = 0
  private commits = 0
  private closingText = ''

  /** `rules` decides which tool calls count as a file change or a commit. */
  constructor(private readonly rules: TurnWorkRules = ChildTurnGuard.workRules(ChildTurnGuard.DEFAULT)) {}

  /** A `turn/start` opened `turn`; a resumed or ordinary later turn starts clean. */
  turnStarted(turn: number): void {
    if (this.turn === turn) return
    this.turn = turn
    this.toolCalls = 0
    this.fileChanges = 0
    this.commits = 0
    this.closingText = ''
  }

  /** One `tool/call` ran in `turn`. */
  toolCalled(turn: number, call: TurnToolCall): void {
    this.turnStarted(turn)
    this.toolCalls += 1
    const kind = ChildTurnGuard.workKind(call, this.rules)
    if (kind === 'file-change') this.fileChanges += 1
    if (kind === 'commit') this.commits += 1
  }

  /** One `assistant/message` spoke in `turn`; the last one is the turn's closing text. */
  assistantSpoke(turn: number, text: string): void {
    this.turnStarted(turn)
    this.closingText = text
  }

  /** What the tracker saw for `turn`, or nothing when it saw no turn at all. */
  observation(turn: number): TurnObservation | undefined {
    if (this.turn !== turn) return undefined
    return { toolCalls: this.toolCalls, fileChanges: this.fileChanges, commits: this.commits, closingText: this.closingText }
  }
}
