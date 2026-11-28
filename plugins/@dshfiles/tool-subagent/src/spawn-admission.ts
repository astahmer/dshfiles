/**
 * Spawn admission: hold a delegation while the host is out of file descriptors
 * or overloaded, then start it when the host recovers.
 *
 * Starting a child is the moment this harness adds a whole agent's worth of
 * work — model calls, tool processes, thread workspaces — to a machine that may
 * already be at its limit. On 2026-11-28 that limit was `kern.maxfiles`: 92 167
 * descriptors held by daemonized editors crashed the Mac while agents kept
 * delegating. So the start reads the host first, waits bounded, and tells the
 * parent why it waited. Nothing is ever killed; pressure only delays a start.
 */

import { setTimeout as delay } from 'node:timers/promises'
import { HostPressure } from './pressure.ts'
import type { HostPressureReading, PressureLimits } from './pressure.ts'

/** Defaults for the `spawnAdmission` row. */
export const DEFAULT_SPAWN_ADMISSION = {
  enabled: true,
  maxOpenFileRatio: 0.6,
  maxLoadPerCore: 3,
  pollIntervalMs: 2_000,
  timeoutMs: 120_000,
} as const

/** The `spawnAdmission` config row: when a delegation waits for the host. */
export interface SpawnAdmissionRow {
  /**
   * Read the host before each child start and hold it while the host is over a
   * limit (default true). Off: delegations start at once, whatever the host
   * holds.
   */
  enabled?: boolean
  /** Hold a start above this fraction of the open-file ceiling (default 0.6). */
  maxOpenFileRatio?: number
  /** Hold a start above this many runnable processes per CPU (default 3). */
  maxLoadPerCore?: number
  /** How often to re-read the host while waiting (default 2000 ms). */
  pollIntervalMs?: number
  /** How long a held start waits for pressure to drop before it fails (default 120000 ms; 0 fails at once). */
  timeoutMs?: number
}

/** A row with every default applied (direct `apply()` bypasses Schemastery's). */
export interface ResolvedSpawnAdmission extends PressureLimits {
  readonly enabled: boolean
  readonly pollIntervalMs: number
  readonly timeoutMs: number
}

/**
 * Fill a row's omitted fields from {@link DEFAULT_SPAWN_ADMISSION}.
 * @param row - the configured row, possibly partial or absent.
 * @returns the limits and timings a start uses.
 */
export const resolveSpawnAdmission = (row: SpawnAdmissionRow | undefined): ResolvedSpawnAdmission => ({
  enabled: row?.enabled ?? DEFAULT_SPAWN_ADMISSION.enabled,
  maxOpenFileRatio: row?.maxOpenFileRatio ?? DEFAULT_SPAWN_ADMISSION.maxOpenFileRatio,
  maxLoadPerCore: row?.maxLoadPerCore ?? DEFAULT_SPAWN_ADMISSION.maxLoadPerCore,
  pollIntervalMs: row?.pollIntervalMs ?? DEFAULT_SPAWN_ADMISSION.pollIntervalMs,
  timeoutMs: row?.timeoutMs ?? DEFAULT_SPAWN_ADMISSION.timeoutMs,
})

/** What one admission pass concluded. */
export interface SpawnAdmissionOutcome {
  /** How long the start was held; 0 when it was admitted on the first read. */
  readonly waitedMs: number
  /** Why it was held, when it was. */
  readonly reason?: string
}

/** The seams the admission loop reads, injected so its timing is testable. */
export interface SpawnAdmissionDeps {
  /** Read the host's pressure; `undefined` means no readable counter. */
  readonly read: () => Promise<HostPressureReading | undefined>
  /** Wait, or reject when the caller's signal fires. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  /** Wall clock in milliseconds. */
  readonly now: () => number
}

const defaultDeps: SpawnAdmissionDeps = {
  read: HostPressure.read,
  sleep: (ms, signal) => delay(ms, undefined, { signal }),
  now: () => Date.now(),
}

/** A held start that never found a recovering host, with the recovery path in its message. */
export class SpawnPressureError extends Error {
  constructor(input: { readonly timeoutMs: number; readonly row: ResolvedSpawnAdmission; readonly reason: string }) {
    super(
      `subagent spawn admission: held the start for ${String(input.timeoutMs)} ms and the host stayed over its limit — ${input.reason}. ` +
        'Nothing was started. Either free the descriptors or the load (the fd watchdog notice names the top holders), ' +
        'or raise spawnAdmission.timeoutMs, spawnAdmission.maxOpenFileRatio or spawnAdmission.maxLoadPerCore in the tool-subagent row.',
    )
    this.name = 'SpawnPressureError'
  }
}

/**
 * Admit one child start, holding it while the host is over a limit.
 * @param input - the resolved row, the caller's signal, and the readable clock.
 * @returns how long the start was held and why.
 * @throws SpawnPressureError when the host never recovers inside `timeoutMs`,
 *   and the caller's abort reason when the signal fires while waiting.
 */
export const awaitSpawnAdmission = async (input: {
  readonly row: ResolvedSpawnAdmission
  readonly signal: AbortSignal
  readonly deps?: Partial<SpawnAdmissionDeps>
}): Promise<SpawnAdmissionOutcome> => {
  const { row, signal } = input
  if (!row.enabled) return { waitedMs: 0 }
  const deps = { ...defaultDeps, ...input.deps }
  const started = deps.now()
  const verdict = async (): Promise<string | undefined> => {
    const pressure = await deps.read()
    if (pressure === undefined) return undefined
    const judged = HostPressure.verdict(pressure, row)
    return judged.blocked ? judged.reason : undefined
  }
  const firstReason = await verdict()
  if (firstReason === undefined) return { waitedMs: 0 }
  let reason = firstReason
  for (;;) {
    signal.throwIfAborted()
    const waitedMs = deps.now() - started
    const remaining = row.timeoutMs - waitedMs
    if (remaining <= 0) throw new SpawnPressureError({ timeoutMs: row.timeoutMs, row, reason })
    await deps.sleep(Math.min(row.pollIntervalMs, remaining), signal)
    const recovered = await verdict()
    if (recovered === undefined) return { waitedMs: deps.now() - started, reason }
    reason = recovered
  }
}
