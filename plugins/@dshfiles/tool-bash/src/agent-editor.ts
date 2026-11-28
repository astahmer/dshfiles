/**
 * The agent shell's editor guard: what `EDITOR`, `VISUAL`, `GIT_EDITOR` and
 * `JJ_EDITOR` name inside every command this tool starts.
 *
 * An agent command that reaches for an interactive editor — `jj describe`
 * without `-m`, `git commit` without `-m` — launches whatever the editor
 * variable names, in a shell nobody watches. On 2026-11-28 that was `fresh`,
 * which daemonized as `fresh --server`, re-parented itself to launchd and
 * watched the whole workspace including `node_modules`: 92 167 open files, in
 * several processes, until the Mac hit `kern.maxfiles` and crashed. Twice.
 *
 * So every shell call this plugin starts exports an editor that refuses: the
 * command fails at once, with the recovery path in its stderr, instead of
 * hanging on a terminal nobody is at or spawning a watcher nobody owns.
 */

/**
 * The default editor: prints the recovery path on stderr and exits 1. Every
 * caller appends the path it wants edited (`$EDITOR <path>`, `sh -c "$GIT_EDITOR
 * <path>"`), which lands in `$1` and is ignored.
 */
export const AGENT_EDITOR_GUARD = `sh -c 'printf "%s\\n" "no interactive editor in an agent shell: pass -m / --message" >&2; exit 1' --`

/** Every variable git, jj and most terminal editors consult, all pointed at one command. */
export const AGENT_EDITOR_VARIABLES = ['EDITOR', 'VISUAL', 'GIT_EDITOR', 'JJ_EDITOR'] as const

/**
 * The ordinary environment every shell call carries.
 * @param editor - the configured command, or `false` to export nothing and let
 *   the deployment's own environment decide.
 * @returns the four editor variables, or an empty map when the guard is off.
 */
export const agentEditorEnv = (editor: string | false): Record<string, string> =>
  editor === false ? {} : Object.fromEntries(AGENT_EDITOR_VARIABLES.map(name => [name, editor]))
