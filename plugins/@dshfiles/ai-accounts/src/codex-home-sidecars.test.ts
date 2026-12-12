import { lstat, mkdir, mkdtemp, readdir as listDirectory, rm, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { materializeCodexShadowHome, type CodexHomeLayout } from './codex-home.js'

/**
 * SQLite deletes a database's `-wal`/`-shm` when its last connection closes, and an atomic write renames its `.tmp-*`
 * file away. When Codex does either between the overlay's directory listing and its next step, the listed name is gone:
 * the overlay must not recreate it as a directory in the shared home. That happened on the owner's Mac (2026-12-11):
 * `~/.codex/state_5.sqlite-shm`, `-wal` and `goals_1.sqlite-{shm,wal}` became empty directories and every
 * `codex app-server` start then failed with `unable to open database file`.
 */
const vanishing = vi.hoisted(() => ({ names: new Set<string>() }))

vi.mock('node:fs/promises', async importOriginal => {
  // SAFETY: the module is node:fs/promises itself; the wrapper forwards every argument and returns readdir's own result.
  const original = await importOriginal<typeof import('node:fs/promises')>()
  // SAFETY: same arguments, same result as the original's overloads; it only removes names after listing them.
  const readdir = (async (...args: Parameters<typeof original.readdir>) => {
    const listed = await original.readdir(...args)
    for (const name of vanishing.names) await original.rm(join(String(args[0]), name), { force: true })
    return listed
  }) as typeof original.readdir
  return { ...original, readdir }
})

let root = ''
let layout: CodexHomeLayout
beforeEach(async () => {
  root = await mkdtemp(join(userInfo().homedir, '.dsh-codex-sidecars-test-'))
  layout = { mode: 'authOverlay', sharedHomePath: join(root, 'shared'), effectiveHomePath: join(root, 'shadow') }
  await mkdir(layout.sharedHomePath)
  await mkdir(join(layout.sharedHomePath, 'rules'))
  for (const file of ['state_5.sqlite', 'state_5.sqlite-shm', 'state_5.sqlite-wal', 'goals_1.sqlite-journal', 'config.toml', 'x.json.tmp-1'])
    await writeFile(join(layout.sharedHomePath, file), '')
})
afterEach(async () => {
  vanishing.names.clear()
  await rm(root, { recursive: true, force: true })
})

const kindOf = async (path: string): Promise<'missing' | 'file' | 'directory' | 'symlink'> => {
  const stats = await lstat(path).catch(() => undefined)
  if (stats === undefined) return 'missing'
  if (stats.isSymbolicLink()) return 'symlink'
  return stats.isDirectory() ? 'directory' : 'file'
}

describe('the Codex shadow overlay and short-lived files', () => {
  it('never turns a listed file that vanished into a directory in the shared home', async () => {
    for (const name of ['state_5.sqlite-shm', 'state_5.sqlite-wal', 'x.json.tmp-1']) vanishing.names.add(name)
    await materializeCodexShadowHome(layout)
    for (const name of ['state_5.sqlite-shm', 'state_5.sqlite-wal', 'x.json.tmp-1'])
      expect(await kindOf(join(layout.sharedHomePath, name)), name).toBe('missing')
  })

  it('links the database and the other entries, never its SQLite sidecars', async () => {
    await materializeCodexShadowHome(layout)
    const linked = await listDirectory(layout.effectiveHomePath)
    expect(linked).toEqual(expect.arrayContaining(['state_5.sqlite', 'config.toml', 'rules', 'sessions']))
    expect(linked.filter(name => /-(?:shm|wal|journal)$/u.test(name))).toEqual([])
    expect(await kindOf(join(layout.sharedHomePath, 'state_5.sqlite-wal'))).toBe('file')
    expect(await kindOf(join(layout.sharedHomePath, 'sessions'))).toBe('directory')
  })
})
