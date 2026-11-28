/**
 * The Promise edge of {@link CommandRunner}: one DSH subprocess per command on
 * the plugin's own `ctx.subprocess` seam, with the caller's deadline as the
 * child's abort signal.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subprocess'
import { homedir } from 'node:os'
import type { CommandOutcome, CommandRunner } from './command-runner.ts'

/** Both collected streams are bounded memory; a spill file would only outlive the reading. */
const MAX_BYTES = 8 * 1024 * 1024
const GRACE_MS = 2_000

/**
 * Build a runner over the Host's subprocess seam.
 * @param ctx - context providing `ctx.subprocess`.
 * @returns a runner, or `undefined` when this Host composes no subprocess
 *   provider (nothing can be probed then, and the readings admit).
 */
export const commandRunner = (ctx: Context): CommandRunner | undefined => {
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) return undefined
  const cwd = homedir()
  return async (argv, options): Promise<CommandOutcome> => {
    const handle = subprocess.spawn({
      argv,
      cwd,
      stdio: { stdin: 'ignore', stdout: { maxBytes: MAX_BYTES }, stderr: { maxBytes: MAX_BYTES } },
      graceMs: GRACE_MS,
      signal: AbortSignal.timeout(options.timeoutMs),
    })
    const outcome = await handle.done.catch(() => undefined)
    return {
      code: outcome === undefined ? null : outcome.exitCode,
      stdout: handle.collected.stdout?.readFrom(0).text ?? '',
      stderr: handle.collected.stderr?.readFrom(0).text ?? '',
    }
  }
}
