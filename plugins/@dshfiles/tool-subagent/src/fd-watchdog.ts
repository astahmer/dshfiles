/**
 * The file-descriptor watchdog: one notice to the user's own threads when this
 * host is about to run out of descriptors, naming the processes that hold them.
 *
 * The 2026-11-28 crashes had no warning a user could act on: `kern.num_files`
 * climbed to `kern.maxfiles` while agents worked, and the machine went down.
 * The watchdog reports; it never kills. Killing a process an agent or the user
 * owns is their decision, not a timer's.
 */

import type { FileHolder } from './fd-holders.ts'

/** Defaults for the `fdWatchdog` row. */
export const DEFAULT_FD_WATCHDOG = {
  enabled: true,
  intervalMs: 30_000,
  notifyRatio: 0.7,
  topProcesses: 5,
  wake: false,
} as const

/** The `fdWatchdog` config row. */
export interface FdWatchdogRow {
  /** Post the notice at all (default true). Off leaves the host unobserved. */
  enabled?: boolean
  /** How often the host's counters are read (default 30000 ms). */
  intervalMs?: number
  /** Notice above this fraction of the open-file ceiling (default 0.7). */
  notifyRatio?: number
  /** How many holder processes the notice names (default 5). */
  topProcesses?: number
  /**
   * Start a turn in an idle thread to deliver the notice (default false: the
   * notice waits in the thread's next turn, and costs no model call by itself).
   */
  wake?: boolean
}

/** A row with every default applied (direct `apply()` bypasses Schemastery's). */
export interface ResolvedFdWatchdog {
  readonly enabled: boolean
  readonly intervalMs: number
  readonly notifyRatio: number
  readonly topProcesses: number
  readonly wake: boolean
}

/** What one reading asks for. */
export interface WatchdogDecision {
  /** Post the notice for this episode now. */
  readonly notify: boolean
  /** The episode latch after this reading: set while the host is over the limit. */
  readonly latched: boolean
}

const resolve = (row: FdWatchdogRow | undefined): ResolvedFdWatchdog => ({
  enabled: row?.enabled ?? DEFAULT_FD_WATCHDOG.enabled,
  intervalMs: row?.intervalMs ?? DEFAULT_FD_WATCHDOG.intervalMs,
  notifyRatio: row?.notifyRatio ?? DEFAULT_FD_WATCHDOG.notifyRatio,
  topProcesses: row?.topProcesses ?? DEFAULT_FD_WATCHDOG.topProcesses,
  wake: row?.wake ?? DEFAULT_FD_WATCHDOG.wake,
})

const decide = (input: {
  readonly openFiles: number
  readonly maxFiles: number
  readonly row: ResolvedFdWatchdog
  readonly latched: boolean
}): WatchdogDecision => {
  if (input.maxFiles <= 0) return { notify: false, latched: false }
  const above = input.openFiles / input.maxFiles > input.row.notifyRatio
  if (!above) return { notify: false, latched: false }
  return { notify: !input.latched, latched: true }
}

const shortPath = (path: string, home: string | undefined): string => {
  if (home === undefined || home.length === 0) return path
  if (path === home) return '~'
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

const notice = (input: {
  readonly openFiles: number
  readonly maxFiles: number
  readonly row: ResolvedFdWatchdog
  readonly holders: readonly FileHolder[]
  readonly home?: string
}): string => {
  const share = Math.round((input.openFiles / input.maxFiles) * 100)
  const limit = Math.round(input.row.notifyRatio * 100)
  const lines = [
    `Host file descriptors: ${String(input.openFiles)} of ${String(input.maxFiles)} open files (${String(share)} %), above the ${String(limit)} % watchdog limit. Nothing was killed.`,
  ]
  if (input.holders.length === 0) {
    lines.push('No per-process listing was available on this platform.')
  } else {
    lines.push('Top holders:')
    for (const holder of input.holders) {
      const cwd = holder.cwd === undefined ? '' : `, cwd ${shortPath(holder.cwd, input.home)}`
      lines.push(`- ${holder.name} (pid ${String(holder.pid)}): ${String(holder.openFiles)} files${cwd}`)
    }
  }
  lines.push(
    'Close or restart the programs above: an editor server left behind by a command in an agent shell is the usual cause, because it watches the whole workspace.',
    'This is the only notice for this episode; it repeats only after the open-file count drops back under the limit.',
  )
  return lines.join('\n')
}

/** The watchdog's rows, episode policy and notice text: one subject, one namespace. */
export class FdWatchdog {
  /**
   * Fill a row's omitted fields from {@link DEFAULT_FD_WATCHDOG}.
   * @param row - the configured row, possibly partial or absent.
   * @returns the settings a watchdog run uses.
   */
  static readonly resolve = resolve

  /**
   * Decide one reading: notify on the first reading above the ratio, stay quiet
   * while the episode lasts, and re-arm once the host drops back under it.
   * @param input - the open-file counts, the resolved row and the current latch.
   * @returns whether to notify, and the latch to carry forward.
   */
  static readonly decide = decide

  /**
   * The one notice an episode posts: what the host holds, who holds it, and that
   * nothing was killed.
   * @param input - the counts, the resolved row, the holders, and the home path to
   *   shorten working directories with.
   * @returns the notice text, as the thread records it.
   */
  static readonly notice = notice
}
