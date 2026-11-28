/**
 * The one way this package runs a host command: a non-shell process, bounded in
 * time and output, so a pressure reading can never become the load it measures.
 *
 * Host code spawns through the DSH subprocess seam, not `node:child_process`;
 * the implementation lives in the Promise edge beside this module.
 */

/** One finished command, as the readings consume it. */
export interface CommandOutcome {
  /** Exit code; null when the process was killed by a signal or never started. */
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

/** Run one command, never through a shell. */
export interface CommandRunner {
  (argv: readonly string[], options: { readonly timeoutMs: number }): Promise<CommandOutcome>
}
