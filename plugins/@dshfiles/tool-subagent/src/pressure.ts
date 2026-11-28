/**
 * Host pressure: how many files this machine already holds open, and how
 * loaded it is, read from the platform's own counters.
 *
 * On 2026-11-28 two crashes came from system-wide file-descriptor exhaustion
 * (`kern.num_files` at `kern.maxfiles`, 184 320) while agents held tens of
 * thousands of descriptors each. Nothing in the harness looked at the host
 * before starting more work, so this module is the one reading both the
 * delegation gate and the fd watchdog use.
 */

import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { cpus, loadavg } from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** One reading of the host's own counters. */
export interface HostPressure {
  /** Files the kernel has open right now, system-wide. */
  readonly openFiles: number
  /** The host's open-file ceiling (`kern.maxfiles`, `/proc/sys/fs/file-nr`'s third field). */
  readonly maxFiles: number
  /** One-minute load average. */
  readonly loadAverage: number
  /** CPUs the load average is measured against. */
  readonly cpuCount: number
}

/** When a reading counts as over the host's limit. */
export interface PressureLimits {
  /** Blocked above this fraction of the open-file ceiling, 0 to 1. */
  readonly maxOpenFileRatio: number
  /** Blocked above this many runnable processes per CPU. */
  readonly maxLoadPerCore: number
}

/** Whether the host is over its limit, and the sentence that says why. */
export interface PressureVerdict {
  readonly blocked: boolean
  /** The first limit the reading crosses, in the words the parent and the user read. */
  readonly reason?: string
}

/** macOS `sysctl -n kern.num_files kern.maxfiles`: open files, then the ceiling. */
export const parseMacFileCounters = (output: string): { openFiles: number; maxFiles: number } | undefined => {
  const [openFiles, maxFiles] = output.trim().split(/\s+/).map(Number)
  if (openFiles === undefined || maxFiles === undefined) return undefined
  if (!Number.isFinite(openFiles) || !Number.isFinite(maxFiles)) return undefined
  return { openFiles, maxFiles }
}

/** Linux `/proc/sys/fs/file-nr`: allocated handles, unused handles, the ceiling. */
export const parseLinuxFileCounters = (text: string): { openFiles: number; maxFiles: number } | undefined => {
  const [allocated, unused, maxFiles] = text.trim().split(/\s+/).map(Number)
  if (allocated === undefined || unused === undefined || maxFiles === undefined) return undefined
  if (!Number.isFinite(allocated) || !Number.isFinite(unused) || !Number.isFinite(maxFiles)) return undefined
  return { openFiles: Math.max(0, allocated - unused), maxFiles }
}

const fileCounters = async (): Promise<{ openFiles: number; maxFiles: number } | undefined> => {
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await run('sysctl', ['-n', 'kern.num_files', 'kern.maxfiles'])
      return parseMacFileCounters(stdout)
    } catch {
      return undefined
    }
  }
  if (process.platform === 'linux') {
    try {
      return parseLinuxFileCounters(await readFile('/proc/sys/fs/file-nr', 'utf8'))
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * Read the host's open-file and load pressure.
 * @returns the reading, or `undefined` when this platform exposes no open-file
 *   counter (Windows) or the counter could not be read; an unknown reading
 *   never blocks work.
 */
export const readHostPressure = async (): Promise<HostPressure | undefined> => {
  const counters = await fileCounters()
  if (counters === undefined) return undefined
  const oneMinute = loadavg().at(0)
  return {
    ...counters,
    loadAverage: oneMinute ?? 0,
    cpuCount: cpus().length,
  }
}

/**
 * Judge one reading against its limits.
 * @param pressure - the reading to judge.
 * @param limits - when a reading counts as over the host's limit.
 * @returns `blocked: false` below every limit, else the reason it is blocked.
 */
export const pressureVerdict = (pressure: HostPressure, limits: PressureLimits): PressureVerdict => {
  if (pressure.maxFiles <= 0) return { blocked: false }
  const fileShare = pressure.openFiles / pressure.maxFiles
  if (fileShare > limits.maxOpenFileRatio) {
    const share = Math.round(fileShare * 100)
    const limit = Math.round(limits.maxOpenFileRatio * 100)
    return {
      blocked: true,
      reason: `${String(pressure.openFiles)} of ${String(pressure.maxFiles)} open files (${String(share)} %) is above the ${String(limit)} % limit`,
    }
  }
  const loadPerCore = pressure.cpuCount > 0 ? pressure.loadAverage / pressure.cpuCount : 0
  if (loadPerCore > limits.maxLoadPerCore) {
    return {
      blocked: true,
      reason: `load average ${pressure.loadAverage.toFixed(1)} is above ${String(limits.maxLoadPerCore)} × ${String(pressure.cpuCount)} cores`,
    }
  }
  return { blocked: false }
}
