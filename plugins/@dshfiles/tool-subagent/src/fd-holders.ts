/**
 * Who holds this host's open files, for the watchdog's notice.
 *
 * Reading the per-process counts is expensive on macOS (one `lsof` walks the
 * kernel's whole file table), so the watchdog only asks when the host is
 * already above its limit, at most once per pressure episode, with a timeout
 * and a cap on how many processes it reports.
 */

import { withSpan } from '@dshfiles/dshx/tracing'
import { execFile } from 'node:child_process'
import { readFile, readdir, readlink } from 'node:fs/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** One process's share of the host's open files. */
export interface FileHolder {
  readonly pid: number
  readonly name: string
  /** Descriptors this process holds, as the count sees them. */
  readonly openFiles: number
  /** Working directory, when the platform reports it. */
  readonly cwd?: string
}

/** A process listing is bounded so a watchdog tick can never become the load. */
const LISTING_TIMEOUT_MS = 20_000
const LISTING_MAX_BYTES = 64 * 1024 * 1024

/**
 * Parse `lsof -nP -F pcf`: `p<pid>` once per process, `c<name>`, then one
 * `f<fd>` line per open file. Fds repeat by value, so they are counted, not
 * collected.
 * @param output - the field output, one record per line.
 * @returns every process with at least one open file, in listing order.
 */
const parseListing = (output: string): readonly FileHolder[] => {
  const counted = new Map<number, { name: string; openFiles: number }>()
  let current: { name: string; openFiles: number } | undefined
  for (const line of output.split('\n')) {
    const field = line.slice(0, 1)
    const value = line.slice(1)
    if (field === 'p') {
      const pid = Number(value)
      current = Number.isSafeInteger(pid) && pid > 0 ? { name: '', openFiles: 0 } : undefined
      if (current !== undefined) counted.set(pid, current)
      continue
    }
    if (current === undefined) continue
    if (field === 'c') current.name = value
    else if (field === 'f') current.openFiles += 1
  }
  return [...counted].flatMap(([pid, holder]) => (holder.openFiles === 0 ? [] : [{ pid, name: holder.name, openFiles: holder.openFiles }]))
}

/**
 * Parse `lsof -a -d cwd -F pn`: `p<pid>` then `n<path>` per process.
 * @param output - the field output, one record per line.
 * @returns each reported process's working directory.
 */
const parseCwds = (output: string): ReadonlyMap<number, string> => {
  const cwds = new Map<number, string>()
  let pid: number | undefined
  for (const line of output.split('\n')) {
    const field = line.slice(0, 1)
    const value = line.slice(1)
    if (field === 'p') {
      const parsed = Number(value)
      pid = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
      continue
    }
    if (field === 'n' && pid !== undefined) cwds.set(pid, value)
  }
  return cwds
}

const currentUser = (): string | undefined => process.env['USER']

const darwinHolders = async (): Promise<readonly FileHolder[]> => {
  const { stdout } = await run('lsof', ['-w', '-nP', '-F', 'pcf'], { timeout: LISTING_TIMEOUT_MS, maxBuffer: LISTING_MAX_BYTES })
  return parseListing(stdout)
}

const linuxHolders = async (): Promise<readonly FileHolder[]> => {
  const entries = await readdir('/proc')
  const holders = await Promise.all(
    entries
      .filter(entry => /^\d+$/u.test(entry))
      .map(async entry => {
        try {
          const openFiles = (await readdir(`/proc/${entry}/fd`)).length
          if (openFiles === 0) return undefined
          const name = (await readFile(`/proc/${entry}/comm`, 'utf8')).trim()
          const cwd = await readlink(`/proc/${entry}/cwd`).catch(() => undefined)
          const holder: FileHolder = { pid: Number(entry), name, openFiles }
          return cwd === undefined ? holder : { ...holder, cwd }
        } catch {
          // A process that exited between the scan and the read is simply absent.
          return undefined
        }
      }),
  )
  return holders.filter(holder => holder !== undefined)
}

const holdersOf = async (): Promise<readonly FileHolder[]> => {
  if (process.platform === 'darwin') return darwinHolders()
  if (process.platform === 'linux') return linuxHolders()
  return []
}

/** Working directories for the few processes a notice names, in one listing. */
const cwdsOf = async (pids: readonly number[]): Promise<ReadonlyMap<number, string>> => {
  if (pids.length === 0) return new Map()
  if (process.platform === 'linux') return new Map()
  const user = currentUser()
  try {
    const { stdout } = await run('lsof', ['-w', '-a', '-d', 'cwd', ...(user === undefined ? [] : ['-u', user]), '-p', pids.join(','), '-F', 'pn'], {
      timeout: LISTING_TIMEOUT_MS,
      maxBuffer: LISTING_MAX_BYTES,
    })
    return parseCwds(stdout)
  } catch {
    return new Map()
  }
}

/**
 * The processes holding the most open files.
 * @param limit - how many to report.
 * @returns the top holders, largest first, with their working directories when
 *   the platform reports them. Empty when the platform has no process listing.
 */
const top = async (limit: number): Promise<readonly FileHolder[]> =>
  withSpan('file holders list', { attributes: { 'os.type': process.platform, 'dshx.fd.limit': limit } }, async span => {
    const holders = await holdersOf()
    const leaders = [...holders].sort((left, right) => right.openFiles - left.openFiles).slice(0, Math.max(1, limit))
    const cwds = await cwdsOf(leaders.map(holder => holder.pid))
    span.setAttribute('dshx.fd.holders', leaders.length)
    return leaders.map(holder => {
      const cwd = cwds.get(holder.pid)
      return cwd === undefined ? holder : { ...holder, cwd }
    })
  })

/** The host's process listing and its parsers: one subject, so one namespace. */
export class FileHolders {
  /**
   * Parse `lsof -nP -F pcf` into per-process counts.
   * @param output - the field output, one record per line.
   * @returns every process with at least one open file.
   */
  static readonly parseListing = parseListing

  /**
   * Parse `lsof -a -d cwd -F pn` into working directories.
   * @param output - the field output, one record per line.
   * @returns each reported process's working directory.
   */
  static readonly parseCwds = parseCwds

  /**
   * The processes holding the most open files.
   * @param limit - how many to report.
   * @returns the top holders, largest first, with their working directories when
   *   the platform reports them. Empty when the platform has no process listing.
   */
  static readonly top = top
}
