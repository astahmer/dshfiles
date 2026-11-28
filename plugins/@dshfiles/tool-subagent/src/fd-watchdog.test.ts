import { describe, expect, it } from 'vitest'
import { FileHolders } from './fd-holders.ts'
import { FdWatchdog } from './fd-watchdog.ts'

/** `lsof -w -nP -F pcf` for two processes: one `p`, one `c`, then one `f` per open file. */
const listing = ['p447', 'cfresh', 'fcwd', 'ftxt', 'ftxt', 'f3', 'p812', 'cnode', 'fcwd', 'f11', ''].join('\n')

const reading = (openFiles: number, maxFiles = 184_320) => ({ openFiles, maxFiles })

describe('open-file holder listing', () => {
  it('counts one fd per f record and keeps each process with its command', () => {
    expect(FileHolders.parseListing(listing)).toEqual([
      { pid: 447, name: 'fresh', openFiles: 4 },
      { pid: 812, name: 'node', openFiles: 2 },
    ])
  })

  it('drops a process with no open files and a truncated record', () => {
    expect(FileHolders.parseListing('p1\ncno-files\np2\ncbash\nfcwd\n')).toEqual([{ pid: 2, name: 'bash', openFiles: 1 }])
    expect(FileHolders.parseListing('fcwd\n')).toEqual([])
  })

  it('reads working directories from a -d cwd listing', () => {
    expect([...FileHolders.parseCwds('p447\nn/Users/me/dev/app\np812\nn/tmp\n')]).toEqual([
      [447, '/Users/me/dev/app'],
      [812, '/tmp'],
    ])
  })
})

describe('fd watchdog', () => {
  const row = FdWatchdog.resolve({})

  it('notifies on the first reading above the ratio and stays quiet for that episode', () => {
    const first = FdWatchdog.decide({ ...reading(140_000), row, latched: false })
    expect(first).toEqual({ notify: true, latched: true })
    expect(FdWatchdog.decide({ ...reading(150_000), row, latched: first.latched })).toEqual({ notify: false, latched: true })
  })

  it('re-arms once the host drops back under the ratio', () => {
    const recovered = FdWatchdog.decide({ ...reading(100_000), row, latched: true })
    expect(recovered).toEqual({ notify: false, latched: false })
    expect(FdWatchdog.decide({ ...reading(140_000), row, latched: recovered.latched }).notify).toBe(true)
  })

  it('stays quiet at exactly the ratio and notifies just above it', () => {
    // 70 % of 184 320 is exactly 129 024 files.
    expect(FdWatchdog.decide({ ...reading(129_024), row, latched: false }).notify).toBe(false)
    expect(FdWatchdog.decide({ ...reading(129_025), row, latched: false }).notify).toBe(true)
  })

  it('follows the configured ratio', () => {
    const strict = FdWatchdog.resolve({ notifyRatio: 0.2 })
    expect(FdWatchdog.decide({ ...reading(40_000), row: strict, latched: false }).notify).toBe(true)
    expect(FdWatchdog.decide({ ...reading(40_000), row, latched: false }).notify).toBe(false)
  })

  it('never notifies a host that reports no ceiling', () => {
    expect(FdWatchdog.decide({ ...reading(9_000, 0), row, latched: false })).toEqual({ notify: false, latched: false })
  })
})

describe('fd watchdog notice', () => {
  const row = FdWatchdog.resolve({ topProcesses: 2 })

  it('names the count, the share, the limit and every holder', () => {
    const text = FdWatchdog.notice({
      ...reading(132_000),
      row,
      home: '/Users/me',
      holders: [
        { pid: 447, name: 'fresh', openFiles: 92_167, cwd: '/Users/me/dev/dshfiles' },
        { pid: 812, name: 'node', openFiles: 1_204 },
      ],
    })
    expect(text).toContain('Host file descriptors: 132000 of 184320 open files (72 %), above the 70 % watchdog limit.')
    expect(text).toContain('Nothing was killed.')
    expect(text).toContain('- fresh (pid 447): 92167 files, cwd ~/dev/dshfiles')
    expect(text).toContain('- node (pid 812): 1204 files')
    expect(text).toContain('This is the only notice for this episode')
  })

  it('says when no per-process listing exists', () => {
    expect(FdWatchdog.notice({ ...reading(140_000), row, holders: [] })).toContain('No per-process listing was available')
  })
})
