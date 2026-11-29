import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Schema } from 'effect'
import { ThreadWorkspaceModel } from './thread-workspace-model.js'
import { ThreadWorkspacesTestSupport, type JjExecutor } from './thread-workspaces-test-support.js'

const jjAvailable = spawnSync('jj', ['--version']).status === 0

const executor: JjExecutor = async ({ args, cwd }) => {
  const result = spawnSync('jj', ['--color=never', '--no-pager', ...args], { cwd, encoding: 'utf8', env: { ...process.env, JJ_CONFIG: '' } })
  return { exitCode: result.status ?? 1, stdout: result.stdout, stderr: result.stderr }
}

const jj = (cwd: string, ...args: string[]): string =>
  execFileSync('jj', ['--color=never', '--no-pager', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, JJ_CONFIG: '' },
  })

const bookmarkTarget = (cwd: string): string => jj(cwd, '--ignore-working-copy', 'log', '--no-graph', '-r', 'main', '-T', 'description.first_line()')
const bookmarkTargetCommitId = (cwd: string): string =>
  jj(cwd, '--ignore-working-copy', 'log', '--no-graph', '-r', 'bookmarks(exact:"main")', '-T', 'commit_id').trim()
const commitIdAt = (cwd: string, revset: string): string => jj(cwd, '--ignore-working-copy', 'log', '--no-graph', '-r', revset, '-T', 'commit_id').trim()
const changeIdAt = (cwd: string, revset: string): string => jj(cwd, '--ignore-working-copy', 'log', '--no-graph', '-r', revset, '-T', 'change_id').trim()
const fullChangeIdAt = (cwd: string, revset: string): string => jj(cwd, '--ignore-working-copy', 'log', '--no-graph', '-r', revset, '-T', 'change_id').trim()

const workspaceNames = (cwd: string): readonly string[] =>
  jj(cwd, '--ignore-working-copy', 'workspace', 'list', '-T', 'name ++ "\\n"')
    .split('\n')
    .filter(name => name.length > 0)
    .sort()

/** Two concurrent operations moved `name` apart, so it points at two commits, as a fetch or a second checkout can leave it. */
const conflictBookmark = (cwd: string, name: string): void => {
  writeFileSync(join(cwd, 'left.txt'), 'left\n')
  jj(cwd, 'commit', '-m', 'left')
  const left = commitIdAt(cwd, '@-')
  writeFileSync(join(cwd, 'right.txt'), 'right\n')
  jj(cwd, 'commit', '-m', 'right')
  jj(cwd, 'bookmark', 'create', name, '-r', left)
  const operation = jj(cwd, '--ignore-working-copy', 'op', 'log', '-n', '1', '--no-graph', '-T', 'self.id()').trim()
  jj(cwd, 'bookmark', 'set', name, '-r', commitIdAt(cwd, '@-'))
  jj(cwd, '--at-op', operation, 'bookmark', 'set', name, '-r', 'main', '--allow-backwards')
}

const settled = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

describe.skipIf(!jjAvailable)('thread workspaces against real jj', () => {
  let root: string
  let repo: string
  const threads = ThreadWorkspacesTestSupport.promiseThreads({ executor })

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'jj-threads-')))
    repo = join(root, 'repo')
    execFileSync('jj', ['git', 'init', repo], { stdio: 'ignore', env: { ...process.env, JJ_CONFIG: '' } })
    jj(repo, 'config', 'set', '--repo', 'user.name', 'Test')
    jj(repo, 'config', 'set', '--repo', 'user.email', 'test@example.com')
    writeFileSync(join(repo, 'shared.txt'), 'one\n')
    jj(repo, 'commit', '-m', 'base')
    jj(repo, 'bookmark', 'create', 'main', '-r', '@-')
  })

  afterEach(() => {
    rmSync(ThreadWorkspaceModel.defaultThreadsDirectory(repo), { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  })

  it('provisions a checked-out workspace on the bookmark and recognises it as a thread', async () => {
    const thread = await threads.provision(repo)
    expect(thread.path).toBe(join(`${repo}-threads`, thread.name))
    expect(existsSync(join(thread.path, 'shared.txt'))).toBe(true)
    expect((await threads.locate(thread.path)).threadName).toBe(thread.name)
    expect((await threads.locate(repo)).threadName).toBeUndefined()
    expect((await threads.list(repo)).map(entry => entry.name)).toEqual([thread.name])
  })

  it("restores a workspace's files to a snapshot and back without touching another workspace", async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(repo, 'shared.txt'), 'project edit\n')
    const before = await threads.snapshotFiles(thread.path)
    writeFileSync(join(thread.path, 'shared.txt'), 'two\n')
    writeFileSync(join(thread.path, 'added.txt'), 'new\n')

    const redo = await threads.restoreFiles(thread.path, before)

    expect(readFileSync(join(thread.path, 'shared.txt'), 'utf8')).toBe('one\n')
    expect(existsSync(join(thread.path, 'added.txt'))).toBe(false)
    expect(readFileSync(join(repo, 'shared.txt'), 'utf8')).toBe('project edit\n')

    await threads.restoreFiles(thread.path, redo)
    expect(readFileSync(join(thread.path, 'shared.txt'), 'utf8')).toBe('two\n')
    expect(readFileSync(join(thread.path, 'added.txt'), 'utf8')).toBe('new\n')
    await expect(threads.restoreFiles(thread.path, 'not-an-operation')).rejects.toThrow('not a jj operation id')
  })

  it('names the revision a snapshot holds: @, or its parent past an empty undescribed change', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'shared.txt'), 'edited\n')
    const edited = await threads.snapshotFiles(thread.path)
    expect(await threads.snapshotRevision(thread.path, edited)).toEqual({ commitId: commitIdAt(thread.path, '@'), changeId: changeIdAt(thread.path, '@') })

    jj(thread.path, 'commit', '-m', 'agent commit')
    const committed = await threads.snapshotFiles(thread.path)
    expect(await threads.snapshotRevision(thread.path, committed)).toEqual({ commitId: commitIdAt(thread.path, '@-'), changeId: changeIdAt(thread.path, '@-') })
    // The snapshot keeps naming the revision as it was, after the working copy moved on.
    writeFileSync(join(thread.path, 'later.txt'), 'later\n')
    await threads.snapshotFiles(thread.path)
    expect((await threads.snapshotRevision(thread.path, edited))?.commitId).not.toBe(commitIdAt(thread.path, '@'))
    expect(await threads.snapshotRevision(thread.path, 'not-an-operation')).toBeNull()
  })

  it('identifies non-thread secondary workspaces by their owning JJ checkout', async () => {
    const secondaryPath = join(root, 'secondary')
    jj(repo, 'workspace', 'add', secondaryPath, '--name', 'secondary')

    const rootLocation = await threads.locate(repo)
    const secondaryLocation = await threads.locate(secondaryPath)

    expect(ThreadWorkspaceModel.isSecondaryWorkspace(rootLocation)).toBe(false)
    expect(ThreadWorkspaceModel.isSecondaryWorkspace(secondaryLocation)).toBe(true)
    expect(secondaryLocation).toMatchObject({ repoRoot: repo, workspaceRoot: secondaryPath, threadName: undefined })
  })

  it('lists and removes an integrated clean secondary workspace at its JJ-reported root only', async () => {
    const secondaryPath = join(root, 'projection-selector')
    const decoyPath = join(ThreadWorkspaceModel.defaultThreadsDirectory(repo), 'projection-selector')
    jj(repo, 'workspace', 'add', secondaryPath, '--name', 'projection-selector')
    mkdirSync(decoyPath, { recursive: true })
    writeFileSync(join(decoyPath, 'keep.txt'), 'decoy\n')

    const listed = await threads.secondaryWorkspaces(repo)
    expect(listed).toContainEqual(expect.objectContaining({ name: 'projection-selector', path: secondaryPath, workingCopyState: 'clean', unlanded: [] }))
    expect(listed.some(workspace => workspace.path === repo)).toBe(false)

    const removed = await threads.discardSecondaryMany({ repoRoot: repo, workspaces: [{ name: 'projection-selector', path: secondaryPath, missing: false }] })

    expect(removed.results).toEqual([{ name: 'projection-selector', path: secondaryPath, status: 'discarded', message: null }])
    expect(existsSync(secondaryPath)).toBe(false)
    expect(readFileSync(join(decoyPath, 'keep.txt'), 'utf8')).toBe('decoy\n')
  })

  it('keeps unlanded revisions of a missing secondary workspace', async () => {
    const secondaryPath = join(root, 'missing-unlanded')
    jj(repo, 'workspace', 'add', secondaryPath, '--name', 'missing-unlanded')
    writeFileSync(join(secondaryPath, 'feature.txt'), 'unlanded work\n')
    jj(secondaryPath, 'commit', '-m', 'feat: unlanded missing workspace')
    rmSync(secondaryPath, { recursive: true, force: true })

    const missing = (await threads.secondaryWorkspaces(repo)).find(workspace => workspace.name === 'missing-unlanded')
    expect(missing).toMatchObject({
      missing: true,
      workingCopyState: 'missing',
      unlanded: [expect.objectContaining({ description: 'feat: unlanded missing workspace' })],
    })

    const result = await threads.discardSecondaryMany({
      repoRoot: repo,
      workspaces: [{ name: 'missing-unlanded', path: secondaryPath, missing: true }],
    })

    expect(result.results[0]).toMatchObject({ status: 'has-work' })
    expect(jj(repo, '--ignore-working-copy', 'workspace', 'list', '-T', 'name ++ "\\n"')).toContain('missing-unlanded')
  })

  it('forgets a missing secondary workspace without removing any path', async () => {
    const secondaryPath = join(root, 'missing-secondary')
    jj(repo, 'workspace', 'add', secondaryPath, '--name', 'missing-secondary')
    rmSync(secondaryPath, { recursive: true, force: true })

    const result = await threads.discardSecondaryMany({
      repoRoot: repo,
      workspaces: [{ name: 'missing-secondary', path: secondaryPath, missing: true }],
    })

    expect(result.results[0]).toMatchObject({ status: 'discarded' })
    expect(existsSync(secondaryPath)).toBe(false)
    expect(jj(repo, '--ignore-working-copy', 'workspace', 'list', '-T', 'name ++ "\\n"')).not.toContain('missing-secondary')
  })

  it('forgets a missing secondary workspace without deleting a folder recreated after preview', async () => {
    const secondaryPath = join(root, 'missing-secondary')
    jj(repo, 'workspace', 'add', secondaryPath, '--name', 'missing-secondary')
    rmSync(secondaryPath, { recursive: true, force: true })

    const missing = (await threads.secondaryWorkspaces(repo)).find(workspace => workspace.name === 'missing-secondary')
    expect(missing).toMatchObject({ missing: true, workingCopyState: 'missing', unlanded: [] })

    mkdirSync(secondaryPath, { recursive: true })
    writeFileSync(join(secondaryPath, 'keep.txt'), 'keep this recreated folder\n')
    const stalePreview = await threads.discardSecondaryMany({
      repoRoot: repo,
      workspaces: [{ name: 'missing-secondary', path: secondaryPath, missing: true }],
    })

    expect(stalePreview.results[0]).toMatchObject({ status: 'error' })
    expect(readFileSync(join(secondaryPath, 'keep.txt'), 'utf8')).toBe('keep this recreated folder\n')
  })

  it('skips a workspace whose root JJ does not know instead of failing the listing', async () => {
    const secondaryPath = join(root, 'known-root')
    jj(repo, 'workspace', 'add', secondaryPath, '--name', 'known-root')
    const withUnknownRoot: JjExecutor = async input => {
      const result = await executor(input)
      if (!input.args.includes('list')) return result
      return { ...result, stdout: `${result.stdout}"unknown-root"\tnull\n` }
    }
    const listing = ThreadWorkspacesTestSupport.promiseThreads({ executor: withUnknownRoot })

    const names = (await listing.secondaryWorkspaces(repo)).map(workspace => workspace.name)

    expect(names).toContain('known-root')
    expect(names).not.toContain('unknown-root')
  })

  it('keeps an outer secondary workspace when it contains another JJ workspace', async () => {
    const outerPath = join(root, 'outer')
    const nestedPath = join(outerPath, 'nested')
    jj(repo, 'workspace', 'add', outerPath, '--name', 'outer')
    jj(outerPath, 'workspace', 'add', nestedPath, '--name', 'nested')

    const listed = await threads.secondaryWorkspaces(repo)

    expect(listed.map(workspace => workspace.name)).not.toContain('outer')
    expect(listed.map(workspace => workspace.name)).toContain('nested')
  })

  it('rechecks a secondary workspace changed after listing before removal', async () => {
    const secondaryPath = join(root, 'changes-after-preview')
    jj(repo, 'workspace', 'add', secondaryPath, '--name', 'changes-after-preview')
    expect(await threads.secondaryWorkspaces(repo)).toContainEqual(
      expect.objectContaining({ name: 'changes-after-preview', workingCopyState: 'clean', unlanded: [] }),
    )
    writeFileSync(join(secondaryPath, 'late-change.txt'), 'keep me\n')

    const result = await threads.discardSecondaryMany({ repoRoot: repo, workspaces: [{ name: 'changes-after-preview', path: secondaryPath, missing: false }] })

    expect(result.results[0]).toMatchObject({ status: 'has-work' })
    expect(existsSync(join(secondaryPath, 'late-change.txt'))).toBe(true)
  })

  it('keeps dirty and unlanded secondary workspaces', async () => {
    const dirtyPath = join(root, 'dirty')
    const unlandedPath = join(root, 'unlanded')
    jj(repo, 'workspace', 'add', dirtyPath, '--name', 'dirty')
    jj(repo, 'workspace', 'add', unlandedPath, '--name', 'unlanded')
    writeFileSync(join(dirtyPath, 'draft.txt'), 'unsnapshotted\n')
    writeFileSync(join(unlandedPath, 'plan.txt'), 'unlanded\n')
    jj(unlandedPath, 'commit', '-m', 'unlanded')

    const listed = await threads.secondaryWorkspaces(repo)
    expect(listed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'dirty', workingCopyState: 'dirty', unlanded: expect.arrayContaining([expect.any(Object)]) }),
        expect.objectContaining({ name: 'unlanded', workingCopyState: 'clean', unlanded: expect.arrayContaining([expect.any(Object)]) }),
      ]),
    )
    const removed = await threads.discardSecondaryMany({
      repoRoot: repo,
      workspaces: [
        { name: 'dirty', path: dirtyPath, missing: false },
        { name: 'unlanded', path: unlandedPath, missing: false },
      ],
    })

    expect(removed.results.map(result => result.status)).toEqual(['has-work', 'has-work'])
    expect(existsSync(dirtyPath)).toBe(true)
    expect(existsSync(unlandedPath)).toBe(true)
  })

  it('refuses a changed name-to-root mapping without touching the new workspace or a same-named decoy', async () => {
    const originalPath = join(root, 'original')
    const replacementPath = join(root, 'replacement')
    const decoyPath = join(ThreadWorkspaceModel.defaultThreadsDirectory(repo), 'secondary')
    jj(repo, 'workspace', 'add', originalPath, '--name', 'secondary')
    mkdirSync(decoyPath, { recursive: true })
    writeFileSync(join(decoyPath, 'keep.txt'), 'decoy\n')
    jj(originalPath, '--ignore-working-copy', 'workspace', 'forget', 'secondary')
    jj(repo, 'workspace', 'add', replacementPath, '--name', 'secondary')

    const result = await threads.discardSecondaryMany({ repoRoot: repo, workspaces: [{ name: 'secondary', path: originalPath, missing: false }] })

    expect(result.results[0]).toMatchObject({ status: 'error' })
    expect(existsSync(replacementPath)).toBe(true)
    expect(readFileSync(join(decoyPath, 'keep.txt'), 'utf8')).toBe('decoy\n')
  })

  it('creates the thread workspace under the name the client already shows', async () => {
    const thread = await threads.provision(repo, undefined, 'thread-c0ffee')
    expect(thread).toEqual({ name: 'thread-c0ffee', path: join(`${repo}-threads`, 'thread-c0ffee') })
    expect((await threads.locate(thread.path)).threadName).toBe('thread-c0ffee')
  })

  it('never hands out a name another thread workspace already holds', async () => {
    const first = await threads.provision(repo, undefined, 'thread-c0ffee')
    const second = await threads.provision(repo, undefined, 'thread-c0ffee')
    expect(second.name).not.toBe(first.name)
    expect(second.path).not.toBe(first.path)
    expect((await threads.locate(second.path)).threadName).toBe(second.name)
  })

  it('branches a new thread from another thread workspace without sharing its checkout', async () => {
    const source = await threads.provision(repo)
    writeFileSync(join(source.path, 'plan.md'), 'plan\n')
    jj(source.path, 'commit', '-m', 'plan')
    const committed = await threads.branchPoint(source.path)
    expect(committed).toBe(commitIdAt(source.path, '@-'))
    const branched = await threads.provision(repo, committed)
    expect(branched.path).not.toBe(source.path)
    expect(readFileSync(join(branched.path, 'plan.md'), 'utf8')).toBe('plan\n')

    writeFileSync(join(source.path, 'draft.md'), 'draft\n')
    expect(await threads.branchPoint(source.path)).toBe(commitIdAt(source.path, '@'))
  })

  it('keeps a spare that jj already lists out of the threads until its record is written', async () => {
    let markSpareAdded = (): void => undefined
    const spareAdded = new Promise<void>(resolve => {
      markSpareAdded = resolve
    })
    let releaseSpare = (): void => undefined
    const spareReleased = new Promise<void>(resolve => {
      releaseSpare = resolve
    })
    let workspaceAdds = 0
    const gatedExecutor: JjExecutor = async input => {
      const result = await executor(input)
      if (input.args[0] !== 'workspace' || input.args[1] !== 'add') return result
      workspaceAdds += 1
      if (workspaceAdds !== 2) return result
      markSpareAdded()
      await spareReleased
      return result
    }
    const gatedThreads = ThreadWorkspacesTestSupport.promiseThreads({ executor: gatedExecutor })
    const thread = await gatedThreads.provision(repo)
    await spareAdded

    expect(jj(repo, '--ignore-working-copy', 'workspace', 'list', '-T', 'name ++ "\\n"').trim().split('\n')).toHaveLength(3)
    expect((await gatedThreads.list(repo)).map(entry => entry.name)).toEqual([thread.name])

    releaseSpare()
    const spares = join(`${repo}-threads`, '.dshfiles-spare-workspaces.json')
    await expect.poll(() => existsSync(spares), { timeout: 20_000 }).toBe(true)
    expect((await gatedThreads.list(repo)).map(entry => entry.name)).toEqual([thread.name])
  })

  describe('a destination that does not name one revision', () => {
    const threadsDirectory = (): string => `${repo}-threads`
    const threadFolders = (): readonly string[] =>
      existsSync(threadsDirectory()) ? readdirSync(threadsDirectory()).filter(name => name.startsWith('thread-')) : []

    it('refuses a conflicted bookmark every time and creates no workspace, however often it is retried', async () => {
      conflictBookmark(repo, 'forked')
      for (const attempt of [1, 2, 3]) {
        await expect(threads.provision(repo, 'forked', 'thread-c0ffee'), `attempt ${attempt}`).rejects.toThrow(
          /The bookmark "forked" is conflicted.*no workspace was created/su,
        )
        expect(workspaceNames(repo)).toEqual(['default'])
        expect(threadFolders()).toEqual([])
      }
    })

    it('names a conflicted bookmark, its revisions and the exact command that resolves it', async () => {
      conflictBookmark(repo, 'forked')
      const targets = jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'bookmarks(exact:"forked")', '-T', 'commit_id.short(12) ++ "\\n"')
        .split('\n')
        .filter(id => id.length > 0)
      expect(targets).toHaveLength(2)
      const refusal = threads.provision(repo, 'forked', 'thread-c0ffee')
      await expect(refusal).rejects.toThrow(/The bookmark "forked" is conflicted/u)
      for (const id of targets) await expect(refusal).rejects.toThrow(`jj bookmark set forked -r ${id}`)
      expect(threadFolders()).toEqual([])
    })

    it('lists the revisions a conflicted bookmark holds, and none for a resolved one', async () => {
      conflictBookmark(repo, 'forked')
      const conflict = await threads.bookmarkConflict({ repoRoot: repo, bookmark: 'forked' })
      expect(conflict.targets.map(target => target.commitId).sort()).toEqual(
        [commitIdAt(repo, 'main'), commitIdAt(repo, 'description(exact:"right\n")')].sort(),
      )
      expect(conflict.targets.map(target => target.summary).sort()).toEqual(['base', 'right'].sort())
      expect((await threads.bookmarkConflict({ repoRoot: repo, bookmark: 'main' })).targets).toEqual([])
    })

    it('points a conflicted bookmark at the chosen revision, then a thread starts from it', async () => {
      conflictBookmark(repo, 'forked')
      const chosen = commitIdAt(repo, 'description(exact:"right\n")')
      await expect(threads.resolveBookmarkConflict({ repoRoot: repo, bookmark: 'forked', commitId: chosen })).resolves.toEqual({
        bookmark: 'forked',
        commitId: chosen,
      })
      expect(commitIdAt(repo, 'forked')).toBe(chosen)
      const thread = await threads.provision(repo, 'forked', 'thread-c0ffee')
      expect(commitIdAt(repo, 'thread-c0ffee@-')).toBe(chosen)
      expect(thread.name).toBe('thread-c0ffee')
    })

    it('restores the conflict with jj undo, the documented way back', async () => {
      conflictBookmark(repo, 'forked')
      const chosen = commitIdAt(repo, 'description(exact:"right\n")')
      await threads.resolveBookmarkConflict({ repoRoot: repo, bookmark: 'forked', commitId: chosen })
      expect((await threads.bookmarkConflict({ repoRoot: repo, bookmark: 'forked' })).targets).toEqual([])
      jj(repo, 'undo')
      expect((await threads.bookmarkConflict({ repoRoot: repo, bookmark: 'forked' })).targets).toHaveLength(2)
    })

    it('refuses a revision the conflicted bookmark does not hold, and leaves it conflicted', async () => {
      conflictBookmark(repo, 'forked')
      const other = commitIdAt(repo, 'description(exact:"left\n")')
      await expect(threads.resolveBookmarkConflict({ repoRoot: repo, bookmark: 'forked', commitId: other })).rejects.toThrow(
        /not one the bookmark "forked" points at/u,
      )
      expect((await threads.bookmarkConflict({ repoRoot: repo, bookmark: 'forked' })).targets).toHaveLength(2)
    })

    it('refuses to move a bookmark that is not conflicted', async () => {
      const before = commitIdAt(repo, 'main')
      await expect(threads.resolveBookmarkConflict({ repoRoot: repo, bookmark: 'main', commitId: before })).rejects.toThrow(/no longer conflicted/u)
      expect(commitIdAt(repo, 'main')).toBe(before)
    })

    it('still gives the thread its name once a real destination is picked after a refusal', async () => {
      conflictBookmark(repo, 'forked')
      await expect(threads.provision(repo, 'forked', 'thread-c0ffee')).rejects.toThrow(/is conflicted/u)
      const thread = await threads.provision(repo, 'main', 'thread-c0ffee')
      expect(thread.name).toBe('thread-c0ffee')
      expect(commitIdAt(repo, 'thread-c0ffee@-')).toBe(bookmarkTargetCommitId(repo))
    })

    it('refuses an ambiguous commit prefix', async () => {
      for (let index = 0; index < 40; index += 1) jj(repo, 'new', 'main', '-m', `sibling ${index}`)
      const commits = jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'all()', '-T', 'commit_id.short(1) ++ "\\n"')
        .split('\n')
        .filter(prefix => prefix.length > 0)
      const shared = commits.find((prefix, index) => commits.indexOf(prefix) !== index)
      if (shared === undefined) throw new Error('expected two of the commits to share a first hex digit')
      await expect(threads.provision(repo, shared)).rejects.toThrow(/more than one revision/u)
      expect(workspaceNames(repo)).toEqual(['default'])
      expect(threadFolders()).toEqual([])
    })

    it.each([
      ['an unknown revision', 'no-such-revision', /"no-such-revision" is not a bookmark or revision/u],
      ['a revset of several revisions', 'main|@', /"main\|@" points at more than one revision/u],
      ['a revset of no revision', 'none()', /"none\(\)" is not a bookmark or revision/u],
      ['a malformed revset', 'main(', /"main\(" is not a bookmark or revision/u],
      ['something that reads as an option', '--output=/tmp/x', /"--output=\/tmp\/x" is not a bookmark or revision/u],
    ])('refuses %s with a recovery path', async (_label, base, message) => {
      await expect(threads.provision(repo, base)).rejects.toThrow(message)
      await expect(threads.provision(repo, base)).rejects.toThrow(/destination bar/u)
      expect(workspaceNames(repo)).toEqual(['default'])
      expect(threadFolders()).toEqual([])
    })

    it('makes no spare for it in the background', async () => {
      conflictBookmark(repo, 'forked')
      threads.prewarm(repo, 'forked')
      threads.prewarm(repo, 'no-such-revision')
      await settled(1_500)
      expect(workspaceNames(repo)).toEqual(['default'])
      expect(threadFolders()).toEqual([])
    })

    it('still branches from an exact commit id', async () => {
      const thread = await threads.provision(repo, bookmarkTargetCommitId(repo))
      expect(commitIdAt(repo, `${thread.name}@-`)).toBe(bookmarkTargetCommitId(repo))
    })
  })

  it('removes what a failed jj workspace add left behind, so a retry cannot pile a second workspace up', async () => {
    // jj registers the workspace and creates its folder before later steps can fail: the shape every leak here takes.
    const failingAdd: JjExecutor = async input => {
      const result = await executor(input)
      if (input.args[0] !== 'workspace' || input.args[1] !== 'add') return result
      return { exitCode: 1, stdout: '', stderr: 'Error: injected failure after registering' }
    }
    const failing = ThreadWorkspacesTestSupport.promiseThreads({ executor: failingAdd })
    await expect(failing.provision(repo, undefined, 'thread-c0ffee')).rejects.toThrow(/injected failure/u)
    await expect(failing.provision(repo, undefined, 'thread-c0ffee')).rejects.toThrow(/injected failure/u)
    expect(workspaceNames(repo)).toEqual(['default'])
    expect(existsSync(join(`${repo}-threads`, 'thread-c0ffee'))).toBe(false)
    expect(
      jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'visible_heads() & empty() & description(exact:"")', '-T', 'working_copies'),
    ).not.toContain('thread-')
    const thread = await threads.provision(repo, undefined, 'thread-c0ffee')
    expect(thread.name).toBe('thread-c0ffee')
    expect((await threads.locate(thread.path)).threadName).toBe('thread-c0ffee')
  })

  it('removes a spare it could not record, so no unrecorded workspace shows up as a thread', async () => {
    const sparesRecord = join(`${repo}-threads`, '.dshfiles-spare-workspaces.json')
    mkdirSync(join(sparesRecord, 'blocker'), { recursive: true })
    let added: () => void = () => undefined
    const workspaceAdded = new Promise<void>(resolve => (added = resolve))
    const observing = ThreadWorkspacesTestSupport.promiseThreads({
      executor: async input => {
        const result = await executor(input)
        if (input.args[0] === 'workspace' && input.args[1] === 'add') added()
        return result
      },
    })
    observing.prewarm(repo)
    await workspaceAdded
    await settled(1_500)
    expect(workspaceNames(repo)).toEqual(['default'])
    expect(readdirSync(`${repo}-threads`).filter(name => name.startsWith('thread-'))).toEqual([])
  })

  it('replaces a spare it cannot claim instead of stranding it', async () => {
    await threads.provision(repo)
    const spares = join(`${repo}-threads`, '.dshfiles-spare-workspaces.json')
    await expect.poll(() => existsSync(spares), { timeout: 20_000 }).toBe(true)
    const spareName = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)))(readFileSync(spares, 'utf8')).main
    if (spareName === undefined) throw new Error('expected a spare for main')
    writeFileSync(join(`${repo}-threads`, spareName, '.jj', 'repo'), '/no/such/store\n')

    const thread = await threads.provision(repo, undefined, 'thread-beef00')

    expect(thread.name).toBe('thread-beef00')
    expect((await threads.locate(thread.path)).threadName).toBe('thread-beef00')
    expect(workspaceNames(repo)).not.toContain(spareName)
    expect(existsSync(join(`${repo}-threads`, spareName))).toBe(false)
  })

  it('checks the next thread out ahead, then hands it over under the requested name on the bookmark as it is now', async () => {
    const first = await threads.provision(repo)
    const spares = join(`${repo}-threads`, '.dshfiles-spare-workspaces.json')
    await expect.poll(() => existsSync(spares), { timeout: 20_000 }).toBe(true)
    const spareName = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)))(readFileSync(spares, 'utf8')).main
    if (spareName === undefined) throw new Error('expected a spare for main')
    expect((await threads.list(repo)).map(entry => entry.name)).toEqual([first.name])

    writeFileSync(join(repo, 'shared.txt'), 'two\n')
    jj(repo, 'commit', '-m', 'moved main')
    jj(repo, 'bookmark', 'set', 'main', '-r', '@-')

    const second = await threads.provision(repo, undefined, 'thread-beef00')
    expect(second).toEqual({ name: 'thread-beef00', path: join(`${repo}-threads`, 'thread-beef00') })
    expect(existsSync(join(`${repo}-threads`, spareName))).toBe(false)
    expect(readFileSync(join(second.path, 'shared.txt'), 'utf8')).toBe('two\n')
    expect((await threads.locate(second.path)).threadName).toBe('thread-beef00')
    expect(commitIdAt(repo, 'thread-beef00@-')).toBe(bookmarkTargetCommitId(repo))
  })

  it('checks a deleted thread workspace out again on its own working-copy revision, even into a re-created empty folder', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'thread.txt'), 'work\n')
    jj(thread.path, 'describe', '-m', 'thread work')
    const workingCopy = commitIdAt(repo, `${thread.name}@`)
    rmSync(thread.path, { recursive: true, force: true })
    mkdirSync(thread.path)

    await threads.restore(repo, thread.path)

    expect(readFileSync(join(thread.path, 'thread.txt'), 'utf8')).toBe('work\n')
    expect(commitIdAt(repo, `${thread.name}@`)).toBe(workingCopy)
    expect((await threads.locate(thread.path)).threadName).toBe(thread.name)
  })

  it('starts a deleted and forgotten thread workspace again from the bookmark', async () => {
    const thread = await threads.provision(repo)
    rmSync(thread.path, { recursive: true, force: true })
    jj(repo, 'workspace', 'forget', thread.name)

    await threads.restore(repo, thread.path)

    expect(existsSync(join(thread.path, 'shared.txt'))).toBe(true)
    expect(commitIdAt(repo, `${thread.name}@-`)).toBe(bookmarkTargetCommitId(repo))
  })

  it('refuses to restore a folder outside the threads directory', async () => {
    await expect(threads.restore(repo, join(root, 'thread-abcdef'))).rejects.toMatchObject({ code: 'not-a-thread' })
  })

  it('can isolate from the current working-copy revision when explicitly requested', async () => {
    writeFileSync(join(repo, 'local-context.txt'), 'existing context\n')
    const base = await threads.workingCopyCommitId(repo)
    const thread = await threads.provision(repo, base)

    expect(readFileSync(join(thread.path, 'local-context.txt'), 'utf8')).toBe('existing context\n')
    expect(readFileSync(join(repo, 'local-context.txt'), 'utf8')).toBe('existing context\n')
    expect((await threads.locate(thread.path)).threadName).toBe(thread.name)
  })

  it('starts a new isolated thread from the configured bookmark, not local checkout commits', async () => {
    writeFileSync(join(repo, 'local-context.txt'), 'checkout only\n')
    jj(repo, 'commit', '-m', 'feat: local checkout context')

    const thread = await threads.provision(repo)

    expect(() => readFileSync(join(thread.path, 'local-context.txt'), 'utf8')).toThrow()
    expect(jj(thread.path, '--ignore-working-copy', 'log', '--no-graph', '-r', '@-', '-T', 'commit_id')).toBe(
      jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'main', '-T', 'commit_id'),
    )
  })

  it('reads one thread status from its workspace without listing siblings', async () => {
    const target = await threads.provision(repo)
    await threads.provision(repo)
    writeFileSync(join(target.path, 'feature.txt'), 'feature\n')
    jj(target.path, 'describe', '-m', 'feat: target only')
    const invocations: { readonly cwd: string; readonly command: string }[] = []
    const focusedThreads = ThreadWorkspacesTestSupport.promiseThreads({
      executor: async input => {
        invocations.push({ cwd: input.cwd, command: input.args[1] ?? '' })
        return executor(input)
      },
    })

    const status = await focusedThreads.status(repo, target.name)

    expect(status).toMatchObject({ name: target.name, path: target.path, unlanded: [{ description: 'feat: target only' }] })
    // The author time travels with each revision, so Land can tell abandoned work from work touched today.
    expect(status.unlanded[0]?.at).toBeGreaterThan(Date.now() - 86_400_000)
    expect(status).toEqual((await threads.list(repo)).find(thread => thread.name === target.name))
    // The bookmark's target and one `jj log` carrying both the unlanded and behind revsets, all inside the workspace.
    expect(invocations).toHaveLength(2)
    expect(invocations.every(invocation => invocation.cwd === target.path && invocation.command === 'log')).toBe(true)
  })

  it('keeps a missing thread checkout discoverable and preserves its unlanded revisions', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'keep this history\n')
    jj(thread.path, 'describe', '-m', 'feat: keep missing checkout work')
    rmSync(thread.path, { recursive: true, force: true })

    const status = (await threads.list(repo)).find(candidate => candidate.name === thread.name)

    expect(status).toMatchObject({ missing: true })
    expect(status?.unlanded.map(revision => revision.description)).toEqual(['feat: keep missing checkout work'])
    expect(existsSync(thread.path)).toBe(false)
  })

  it('uses main@origin for status and cleanup safety when local main is absent', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'work.txt'), 'unlanded\n')
    jj(thread.path, 'commit', '-m', 'unlanded work')
    const origin = join(root, 'origin.git')
    execFileSync('git', ['init', '--bare', origin], { stdio: 'ignore' })
    jj(repo, 'git', 'remote', 'add', 'origin', origin)
    jj(repo, 'git', 'push', '--remote', 'origin', '--bookmark', 'main')
    jj(repo, 'git', 'fetch', '--remote', 'origin')
    jj(repo, 'bookmark', 'delete', 'main')

    const status = await threads.status(repo, thread.name)
    expect(status.unlanded.map(revision => revision.description)).toContain('unlanded work')
    expect((await threads.list(repo)).find(item => item.name === thread.name)?.unlanded).toEqual(status.unlanded)
    expect(await threads.discardMany({ repoRoot: repo, names: [thread.name], force: false })).toMatchObject({
      results: [{ name: thread.name, status: 'has-work' }],
    })
  })
  it('reports a workspace that only sits behind the bookmark as behind with nothing to integrate', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(repo, 'shared.txt'), 'one\nadvanced\n')
    jj(repo, 'commit', '-m', 'feat: advance main')
    jj(repo, 'bookmark', 'set', 'main', '-r', '@-')

    const status = (await threads.list(repo)).find(candidate => candidate.name === thread.name)

    expect(status).toMatchObject({ unlanded: [], behind: true, behindCount: 1, missing: false })
  })

  it('never counts a thread’s own pending revisions as being behind the bookmark', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'feat: pending work')

    const status = await threads.status(repo, thread.name)

    expect(status).toMatchObject({ behind: false, behindCount: 0 })
    expect(status.unlanded.map(revision => revision.description)).toEqual(['feat: pending work'])
  })

  it('counts every bookmark commit the workspace lacks', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(repo, 'one.txt'), 'one\n')
    jj(repo, 'commit', '-m', 'feat: first')
    writeFileSync(join(repo, 'two.txt'), 'two\n')
    jj(repo, 'commit', '-m', 'feat: second')
    jj(repo, 'bookmark', 'set', 'main', '-r', '@-')

    expect((await threads.status(repo, thread.name)).behindCount).toBe(2)
  })

  it('leaves a landed workspace on the bookmark with no pending work and no stale base', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'feat: landed feature')
    writeFileSync(join(repo, 'other.txt'), 'other\n')
    jj(repo, 'commit', '-m', 'other work')
    jj(repo, 'bookmark', 'set', 'main', '-r', '@-')

    const outcome = await threads.land(thread.path)
    const status = await threads.status(repo, thread.name)

    expect(outcome.status).toBe('landed')
    expect(status).toMatchObject({ unlanded: [], behind: false, behindCount: 0, rebasedAt: expect.any(Number) })
  })

  it('keeps an exact review range readable after removing the landed workspace', async () => {
    const thread = await threads.provision(repo)
    const baseChangeId = fullChangeIdAt(repo, 'main')
    writeFileSync(join(thread.path, 'reviewable.txt'), 'review me\\n')
    jj(thread.path, 'describe', '-m', 'feat: reviewable work')
    const outcome = await threads.land(thread.path)
    expect(outcome.status).toBe('landed')
    const expectedTip = fullChangeIdAt(repo, 'main')

    await expect(threads.discard({ repoRoot: repo, name: thread.name, force: false })).resolves.toMatchObject({ status: 'discarded' })
    const history = await threads.reviewHistory({ repoRoot: repo, name: thread.name })

    expect(history.repoRoot).toBe(repo)
    expect(history.integrations).toMatchObject([{ baseChangeId, tipChangeId: expectedTip }])
    expect(existsSync(thread.path)).toBe(false)
  })

  it('keeps every land of a thread that keeps working after it integrates', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'first.txt'), 'first\n')
    jj(thread.path, 'describe', '-m', 'feat: first slice')
    await threads.land(thread.path)
    const firstTip = changeIdAt(repo, 'main')
    jj(thread.path, 'new')
    writeFileSync(join(thread.path, 'second.txt'), 'second\n')
    jj(thread.path, 'describe', '-m', 'feat: second slice')

    await threads.land(thread.path)
    const status = await threads.status(repo, thread.name)

    expect(status.integrations?.map(record => record.tipChangeId)).toEqual([firstTip, changeIdAt(repo, 'main')])
    expect(status.integrations?.at(-1)?.at).toBe(status.rebasedAt)
  })

  it('reads a land recorded before the history existed as its only entry', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(
      join(ThreadWorkspaceModel.defaultThreadsDirectory(repo), '.dshfiles-rebase-timestamps.json'),
      JSON.stringify({ [thread.name]: { at: 1_000, tipChangeId: 'tip' } }),
    )

    expect((await threads.status(repo, thread.name)).integrations).toEqual([{ at: 1_000, tipChangeId: 'tip' }])
  })

  it('lists local bookmarks and starts a thread from the chosen one', async () => {
    jj(repo, 'bookmark', 'create', 'feature', '-r', '@')
    jj(repo, 'describe', '-m', 'feature base')
    expect(await threads.bookmarks(repo)).toEqual({ current: 'feature', names: ['feature', 'main'] })
    const thread = await threads.provision(repo, 'feature')
    expect(jj(thread.path, 'log', '--no-graph', '-r', '@-', '-T', 'description.first_line()')).toBe('feature base')
    expect((await threads.bookmarks(thread.path)).current).toBe('feature')
  })

  it('renders a compact graph of the thread, configured bookmark, origin bookmark, and default workspace', async () => {
    const thread = await threads.provision(repo)
    // The spare for the next thread is checked out in the background; it records its own operation.
    await expect.poll(() => existsSync(join(`${repo}-threads`, '.dshfiles-spare-workspaces.json')), { timeout: 20_000 }).toBe(true)
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'feat: graph preview')
    jj(repo, 'git', 'remote', 'add', 'origin', join(repo, '.git'))
    jj(repo, 'git', 'fetch', '--remote', 'origin')
    const operationBefore = jj(thread.path, '--ignore-working-copy', 'op', 'log', '--limit', '1', '--no-graph', '-T', 'id').trim()

    const graph = await threads.revisionGraph(thread.path)
    const operationAfter = jj(thread.path, '--ignore-working-copy', 'op', 'log', '--limit', '1', '--no-graph', '-T', 'id').trim()

    expect(graph).toContain('feat: graph preview')
    expect(graph).toContain('main')
    expect(graph).toContain('main@origin')
    expect(graph).toContain('default@')
    expect(graph.split('\n').some(line => line.startsWith('@ '))).toBe(true)
    expect(graph.split('\n').length).toBeLessThan(24)
    expect(operationAfter).toBe(operationBefore)
  })

  it('refuses to show a graph for the shared checkout', async () => {
    await expect(threads.revisionGraph(repo)).rejects.toMatchObject({ code: 'not-a-thread' })
  })

  it('renders the graph when no origin bookmark exists', async () => {
    const thread = await threads.provision(repo)

    const graph = await threads.revisionGraph(thread.path)

    expect(graph).toContain('main')
    expect(graph).toContain('default@')
    expect(graph).not.toContain('main@origin')
  })

  it('reads legacy rebase timestamps without a stored tip revision', async () => {
    const thread = await threads.provision(repo)
    const rebasedAt = Date.now()
    writeFileSync(join(ThreadWorkspaceModel.defaultThreadsDirectory(repo), '.dshfiles-rebase-timestamps.json'), JSON.stringify({ [thread.name]: rebasedAt }))

    const status = await threads.status(repo, thread.name)

    expect(status.rebasedAt).toBe(rebasedAt)
    expect(status.rebasedTipChangeId).toBeUndefined()
  })

  it('runs Project Checks on the exact rebased candidate before moving the bookmark', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'verified feature\n')
    jj(thread.path, 'describe', '-m', 'feat: verified feature')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)
    const verifiedCandidates: string[] = []

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async location => location.threadName === thread.name,
      verifyCandidate: async candidate => {
        verifiedCandidates.push(candidate.workingCopyCommitId)
        expect(candidate.attempt).toBe(1)
        expect(await threads.workingCopyCommitId(thread.path)).toBe(candidate.workingCopyCommitId)
        expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
        return { status: 'passed' }
      },
    })

    expect(outcome).toMatchObject({ status: 'landed', head: { commitId: verifiedCandidates[0] } })
    expect(verifiedCandidates).toHaveLength(1)
    expect(bookmarkTargetCommitId(repo)).toBe(verifiedCandidates[0])
    expect(bookmarkTargetCommitId(repo)).not.toBe(bookmarkBefore)
  })

  it('reports a metadata warning after a verified land', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'verified feature\n')
    jj(thread.path, 'describe', '-m', 'feat: verified feature')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    writeFileSync(join(ThreadWorkspaceModel.defaultThreadsDirectory(repo), '.dshfiles-rebase-timestamps.json'), 'not json')

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => ({ status: 'passed' }),
    })

    expect(bookmarkTarget(repo)).toBe('feat: verified feature')
    expect(outcome).toMatchObject({ status: 'landed', warning: expect.stringContaining('history') })
  })

  it('does not move the bookmark when Project Checks reject the rebased candidate', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'unverified feature\n')
    jj(thread.path, 'describe', '-m', 'feat: unverified feature')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => ({ status: 'failed', message: 'post-rebase test failed' }),
    })

    expect(outcome).toEqual({ status: 'verification-failed', message: 'post-rebase test failed' })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
  })

  it('rejects a stale completion source before rebasing the thread', async () => {
    const thread = await threads.provision(repo)
    const staleSourceRevision = await threads.workingCopyCommitId(thread.path)
    writeFileSync(join(thread.path, 'feature.txt'), 'changed after checks\n')
    jj(thread.path, 'describe', '-m', 'feat: changed after checks')
    const currentSourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: staleSourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => ({ status: 'passed' }),
    })

    expect(outcome).toMatchObject({ status: 'verification-stale' })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
    expect(await threads.workingCopyCommitId(thread.path)).toBe(currentSourceRevision)
  })

  it('does not replay an exact patch already represented on the bookmark', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(repo, 'shared.txt'), 'one\nrepresented\n')
    jj(repo, 'describe', '-m', 'feat: target patch')
    jj(repo, 'bookmark', 'set', 'main', '-r', '@')
    writeFileSync(join(thread.path, 'shared.txt'), 'one\nrepresented\n')
    jj(thread.path, 'describe', '-m', 'feat: duplicate thread patch')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)
    let verified = false

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => {
        verified = true
        return { status: 'passed' }
      },
    })

    expect(outcome).toMatchObject({ status: 'already-integrated', revisions: [{ commitId: sourceRevision }] })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
    expect(await threads.workingCopyCommitId(thread.path)).toBe(sourceRevision)
    expect(verified).toBe(false)
  })

  it('blocks mixed represented and unique work before candidate verification', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(repo, 'shared.txt'), 'one\nrepresented\n')
    jj(repo, 'describe', '-m', 'feat: target patch')
    jj(repo, 'bookmark', 'set', 'main', '-r', '@')
    writeFileSync(join(thread.path, 'shared.txt'), 'one\nrepresented\n')
    jj(thread.path, 'describe', '-m', 'feat: represented thread patch')
    jj(thread.path, 'new')
    writeFileSync(join(thread.path, 'unique.txt'), 'unique work\n')
    jj(thread.path, 'describe', '-m', 'feat: unique thread patch')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)
    let verified = false

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => {
        verified = true
        return { status: 'passed' }
      },
    })

    expect(outcome.status).toBe('patch-equivalent-work')
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
    expect(await threads.workingCopyCommitId(thread.path)).toBe(sourceRevision)
    expect(verified).toBe(false)
  })

  it('blocks detached thread-owned work without moving the bookmark', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'detached.txt'), 'detached work\n')
    jj(thread.path, 'describe', '-m', 'feat: detached thread work')
    const detachedCommitId = await threads.workingCopyCommitId(thread.path)
    jj(thread.path, 'new', 'main')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)
    let verified = false

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => {
        verified = true
        return { status: 'passed' }
      },
    })

    expect(outcome).toMatchObject({ status: 'detached-work', revisions: [{ commitId: detachedCommitId }] })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
    expect(verified).toBe(false)
  })

  it('does not block a thread on a sibling workspace detached head', async () => {
    const thread = await threads.provision(repo)
    const sibling = await threads.provision(repo)
    writeFileSync(join(sibling.path, 'sibling-detached.txt'), 'sibling work\n')
    jj(sibling.path, 'describe', '-m', 'feat: sibling detached work')
    const siblingDetachedCommitId = await threads.workingCopyCommitId(sibling.path)
    jj(sibling.path, 'new', 'main')
    writeFileSync(join(thread.path, 'target.txt'), 'target work\n')
    jj(thread.path, 'describe', '-m', 'feat: target work')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    let verified = false

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => {
        verified = true
        return { status: 'passed' }
      },
    })

    expect(outcome).toMatchObject({ status: 'landed' })
    expect(verified).toBe(true)
    expect(jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', `all() ~ ::main`, '-T', 'commit_id')).toContain(siblingDetachedCommitId)
  })

  it('treats a foreign thread-prefixed workspace as unmanaged instead of pausing integration', async () => {
    const thread = await threads.provision(repo)
    const foreign = join(root, 'mywork')
    jj(repo, 'workspace', 'add', foreign, '--name', 'thread-mywork', '-r', 'main')
    writeFileSync(join(foreign, 'foreign.txt'), 'foreign work\n')
    jj(foreign, 'describe', '-m', 'feat: foreign detached work')
    jj(foreign, 'new', 'main')
    writeFileSync(join(thread.path, 'target.txt'), 'target work\n')
    jj(thread.path, 'describe', '-m', 'feat: target work')

    expect((await threads.list(repo)).map(entry => entry.name)).toEqual([thread.name])
    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: await threads.workingCopyCommitId(thread.path),
      authorize: async () => true,
      verifyCandidate: async () => ({ status: 'passed' }),
    })
    expect(outcome).toMatchObject({ status: 'landed' })
  })

  it('fails closed on binary patches whose equivalence cannot be proven', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'binary.dat'), Buffer.from([0, 255, 1, 0]))
    jj(thread.path, 'describe', '-m', 'feat: binary payload')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)
    let verified = false

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => {
        verified = true
        return { status: 'passed' }
      },
    })

    expect(outcome).toMatchObject({ status: 'patch-equivalence-unavailable', revisions: [{ commitId: sourceRevision }] })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
    expect(await threads.workingCopyCommitId(thread.path)).toBe(sourceRevision)
    expect(verified).toBe(false)
  })

  it('rejects work added during candidate checks before moving the bookmark', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'candidate feature\n')
    jj(thread.path, 'describe', '-m', 'feat: candidate feature')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)

    const outcome = await threads.landVerified({
      path: thread.path,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => {
        writeFileSync(join(thread.path, 'late.txt'), 'late work\n')
        jj(thread.path, 'describe', '-m', 'feat: late work')
        return { status: 'passed' }
      },
    })

    expect(outcome).toMatchObject({ status: 'verification-stale' })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
  })

  it('does not move the bookmark when candidate checks are cancelled', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'cancelled feature\n')
    jj(thread.path, 'describe', '-m', 'feat: cancelled feature')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)
    const controller = new AbortController()

    const outcome = await threads.landVerified({
      path: thread.path,
      signal: controller.signal,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async () => {
        controller.abort()
        return { status: 'cancelled' }
      },
    })

    expect(outcome).toEqual({ status: 'verification-cancelled' })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
  })

  it('confirms a completed bookmark move even if cancellation arrives immediately afterward', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'landed before cancellation\n')
    jj(thread.path, 'describe', '-m', 'feat: landed before cancellation')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const controller = new AbortController()
    const verifiedCandidates: string[] = []
    const abortAfterMoveExecutor: JjExecutor = async input => {
      const result = await executor(input)
      if (input.args.includes('bookmark') && input.args.includes('move')) controller.abort()
      return result
    }
    const guardedThreads = ThreadWorkspacesTestSupport.promiseThreads({
      executor: abortAfterMoveExecutor,
    })

    const outcome = await guardedThreads.landVerified({
      path: thread.path,
      signal: controller.signal,
      expectedSourceRevision: sourceRevision,
      authorize: async () => true,
      verifyCandidate: async candidate => {
        verifiedCandidates.push(candidate.workingCopyCommitId)
        return { status: 'passed' }
      },
    })

    expect(outcome).toMatchObject({ status: 'landed', head: { commitId: verifiedCandidates[0] } })
    expect(controller.signal.aborted).toBe(true)
    expect(bookmarkTargetCommitId(repo)).toBe(verifiedCandidates[0])
  })

  it('fails closed when JJ truncates revision metadata', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'truncated output case\n')
    jj(thread.path, 'describe', '-m', 'feat: truncated output case')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)
    const lossyExecutor: JjExecutor = async input => {
      const result = await executor(input)
      return input.args.some(argument => argument.includes('change_id ++')) ? { ...result, stdoutLossy: true } : result
    }
    const guardedThreads = ThreadWorkspacesTestSupport.promiseThreads({
      executor: lossyExecutor,
    })

    await expect(
      guardedThreads.landVerified({
        path: thread.path,
        expectedSourceRevision: sourceRevision,
        authorize: async () => true,
        verifyCandidate: async () => ({ status: 'passed' }),
      }),
    ).rejects.toMatchObject({ code: 'jj-failed' })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
    expect(await threads.workingCopyCommitId(thread.path)).toBe(sourceRevision)
  })

  it('fails closed on malformed revision rows instead of treating them as empty', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'malformed output case\n')
    jj(thread.path, 'describe', '-m', 'feat: malformed output case')
    const sourceRevision = await threads.workingCopyCommitId(thread.path)
    const bookmarkBefore = bookmarkTargetCommitId(repo)
    const malformedExecutor: JjExecutor = async input => {
      const result = await executor(input)
      return input.args.some(argument => argument.includes('change_id ++')) ? { ...result, stdout: 'malformed\\tmetadata\\n' } : result
    }
    const guardedThreads = ThreadWorkspacesTestSupport.promiseThreads({
      executor: malformedExecutor,
    })

    await expect(
      guardedThreads.landVerified({
        path: thread.path,
        expectedSourceRevision: sourceRevision,
        authorize: async () => true,
        verifyCandidate: async () => ({ status: 'passed' }),
      }),
    ).rejects.toMatchObject({ code: 'jj-failed' })
    expect(bookmarkTargetCommitId(repo)).toBe(bookmarkBefore)
    expect(await threads.workingCopyCommitId(thread.path)).toBe(sourceRevision)
  })

  it('reports a warning when the land record cannot be written', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'feat: add feature')
    writeFileSync(join(ThreadWorkspaceModel.defaultThreadsDirectory(repo), '.dshfiles-rebase-timestamps.json'), 'not json')

    const outcome = await threads.land(thread.path)

    expect(bookmarkTarget(repo)).toBe('feat: add feature')
    expect(outcome).toMatchObject({ status: 'landed', warning: expect.stringContaining('history') })
  })

  it('rebases described work onto the bookmark and leaves a fresh working copy', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'feat: add feature')
    writeFileSync(join(repo, 'other.txt'), 'other\n')
    jj(repo, 'commit', '-m', 'other work')
    jj(repo, 'bookmark', 'set', 'main', '-r', '@-')

    const phases: string[] = []
    const outcome = await threads.land(thread.path, { onProgress: phase => phases.push(phase) })
    expect(phases).toEqual(['queued', 'validating', 'rebasing'])
    expect(outcome).toMatchObject({
      status: 'landed',
      revisions: [{ description: 'feat: add feature', conflict: false }],
      head: { description: 'feat: add feature' },
    })
    expect(bookmarkTarget(repo)).toBe('feat: add feature')
    expect(jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'main-', '-T', 'description.first_line()')).toBe('other work')
    const [status] = await threads.list(repo)
    const tipChangeId = changeIdAt(repo, 'main')
    expect(outcome.status).toBe('landed')
    if (outcome.status !== 'landed') throw new Error('Expected a landed result.')
    expect(outcome.recordedAt).toEqual(expect.any(Number))
    expect(status).toMatchObject({ unlanded: [], behind: false, rebasedAt: outcome.recordedAt, rebasedTipChangeId: tipChangeId })
    const reloaded = ThreadWorkspacesTestSupport.promiseThreads({ executor })
    expect((await reloaded.list(repo))[0]?.rebasedAt).toBe(status?.rebasedAt)
    expect((await reloaded.list(repo))[0]?.rebasedTipChangeId).toBe(tipChangeId)
  })

  it("starts and lands a thread on the project's own main branch instead of main", async () => {
    jj(repo, 'new', 'main')
    writeFileSync(join(repo, 'develop.txt'), 'develop only\n')
    jj(repo, 'commit', '-m', 'develop base')
    jj(repo, 'bookmark', 'create', 'develop', '-r', '@-')
    const mainBefore = jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'main', '-T', 'commit_id')
    const projectThreads = ThreadWorkspacesTestSupport.promiseThreads({
      executor,
      settings: { repositoryBookmarks: [{ repository: repo, bookmark: 'develop' }] },
    })
    try {
      const thread = await projectThreads.provision(repo)
      expect(readFileSync(join(thread.path, 'develop.txt'), 'utf8')).toBe('develop only\n')
      writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
      jj(thread.path, 'describe', '-m', 'feat: on develop')
      const landed = await projectThreads.land(thread.path)
      expect(landed).toMatchObject({ status: 'landed' })
      expect(jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'develop', '-T', 'description.first_line()')).toBe('feat: on develop')
      expect(jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'main', '-T', 'commit_id')).toBe(mainBefore)
    } finally {
      await projectThreads.dispose()
    }
  })

  it('lands work onto an explicitly selected bookmark without moving main', async () => {
    const thread = await threads.provision(repo)
    const mainBefore = jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'main', '-T', 'commit_id')
    jj(repo, 'bookmark', 'create', 'work/target', '-r', 'main')
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'feat: add feature')

    const location = await threads.locate(thread.path)
    if (location.threadName === undefined) throw new Error('Expected a thread workspace.')
    const outcome = await threads.landAt({ ...location, threadName: location.threadName }, { bookmark: 'work/target' })

    expect(outcome.status).toBe('landed')
    expect(jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'work/target', '-T', 'description.first_line()')).toBe('feat: add feature')
    expect(jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'main', '-T', 'commit_id')).toBe(mainBefore)
  })

  it('syncs the default checkout to the exact landed commit even if the bookmark advances later', async () => {
    writeFileSync(join(repo, '.secret.json'), 'local\n')
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'feat: add feature')
    const landed = await threads.land(thread.path)
    expect(landed.status).toBe('landed')
    if (landed.status !== 'landed' || landed.head === undefined) throw new Error('Expected a landed commit id.')
    const landedCommitId = landed.head.commitId

    jj(thread.path, 'new', 'main')
    writeFileSync(join(thread.path, 'later.txt'), 'later work\n')
    jj(thread.path, 'describe', '-m', 'feat: later work')
    jj(thread.path, 'bookmark', 'set', 'main', '-r', '@')
    const laterBookmarkTarget = bookmarkTargetCommitId(repo)
    expect(laterBookmarkTarget).not.toBe(landedCommitId)

    const [command = '', ...args] = ThreadWorkspaceModel.checkoutSyncArgv({
      repoRoot: repo,
      workspace: 'default',
      bookmark: 'main',
      revision: landedCommitId,
    })
    const synced = spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, JJ_CONFIG: '' } })
    expect(Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(synced.stdout)).toMatchObject({
      ok: true,
      data: { status: 'synced', to: landedCommitId, kept: [{ description: '' }], changedFiles: ['feature.txt'] },
    })
    expect(commitIdAt(repo, 'default@-')).toBe(landedCommitId)
    expect(bookmarkTargetCommitId(repo)).toBe(laterBookmarkTarget)
    expect(readFileSync(join(repo, 'feature.txt'), 'utf8')).toBe('feature\n')
    expect(() => readFileSync(join(repo, 'later.txt'))).toThrow()
    expect(readFileSync(join(repo, '.secret.json'), 'utf8')).toBe('local\n')
  })

  it('rebases a located thread without resolving its workspace a second time', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'feat: add feature')
    const invocations: string[][] = []
    const observedThreads = ThreadWorkspacesTestSupport.promiseThreads({
      executor: async input => {
        invocations.push([...input.args])
        return executor(input)
      },
    })
    const location = await threads.locate(thread.path)
    const threadName = location.threadName
    if (threadName === undefined) throw new Error('Expected a thread workspace.')

    const outcome = await observedThreads.landAt({ ...location, threadName })
    expect(outcome).toMatchObject({ status: 'landed' })
    expect(invocations).toHaveLength(6)
    expect(invocations.some(args => args.includes('root'))).toBe(false)
  })

  it('requires a description before rebasing placeholder work', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'feature.txt'), 'feature\n')
    jj(thread.path, 'describe', '-m', 'wip')
    expect(await threads.land(thread.path)).toMatchObject({ status: 'needs-description' })
    expect(bookmarkTarget(repo)).toBe('base')
  })

  it('reports conflicting files and keeps the bookmark where it was', async () => {
    const thread = await threads.provision(repo)
    writeFileSync(join(thread.path, 'shared.txt'), 'thread\n')
    jj(thread.path, 'describe', '-m', 'thread edit')
    writeFileSync(join(repo, 'shared.txt'), 'main\n')
    jj(repo, 'commit', '-m', 'main edit')
    jj(repo, 'bookmark', 'set', 'main', '-r', '@-')

    expect(await threads.land(thread.path)).toMatchObject({ status: 'conflicted', files: ['shared.txt'] })
    expect(bookmarkTarget(repo)).toBe('main edit')
  })

  it('discards an empty thread completely and refuses one with revisions to rebase', async () => {
    const empty = await threads.provision(repo)
    const busy = await threads.provision(repo)
    writeFileSync(join(busy.path, 'draft.txt'), 'draft\n')

    expect(await threads.discard({ repoRoot: repo, name: empty.name, force: false })).toEqual({ status: 'discarded' })
    expect(existsSync(empty.path)).toBe(false)
    expect(jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'heads(mutable()) & empty() ~ working_copies()', '-T', 'commit_id')).toBe('')

    expect(await threads.discard({ repoRoot: repo, name: busy.name, force: false })).toMatchObject({ status: 'has-work' })
    expect(existsSync(join(busy.path, 'draft.txt'))).toBe(true)
    expect(await threads.discard({ repoRoot: repo, name: busy.name, force: true })).toEqual({ status: 'discarded' })
    expect((await threads.list(repo)).map(entry => entry.name)).toEqual([])
  })

  it('forgets safe workspaces together while retaining work-bearing workspaces', async () => {
    const first = await threads.provision(repo)
    const second = await threads.provision(repo)
    const busy = await threads.provision(repo)
    writeFileSync(join(busy.path, 'draft.txt'), 'draft\n')
    const calls: string[][] = []
    const measuredThreads = ThreadWorkspacesTestSupport.promiseThreads({
      executor: async input => {
        calls.push([...input.args])
        return executor(input)
      },
    })

    const result = await measuredThreads.discardMany({ repoRoot: repo, names: [first.name, second.name, busy.name], force: false })

    expect(result.results).toEqual([
      { name: busy.name, status: 'has-work', revisions: expect.any(Array), error: null },
      { name: first.name, status: 'discarded', revisions: [], error: null },
      { name: second.name, status: 'discarded', revisions: [], error: null },
    ])
    expect(calls.filter(args => args.includes('forget') && args.includes('workspace'))).toEqual([
      ['--ignore-working-copy', 'workspace', 'forget', first.name, second.name],
    ])
    expect(existsSync(first.path)).toBe(false)
    expect(existsSync(second.path)).toBe(false)
    expect(existsSync(join(busy.path, 'draft.txt'))).toBe(true)
  })

  it('dates every working copy and abandons only the empty revisions nothing builds on', async () => {
    const thread = await threads.provision(repo)
    const changedAt = await threads.workingCopyChangedAt(repo)
    expect(changedAt.get(thread.name)).toBeGreaterThan(Date.now() - 60_000)
    expect(changedAt.has('default')).toBe(true)

    jj(repo, '--ignore-working-copy', 'new', 'main', '--no-edit')
    jj(repo, '--ignore-working-copy', 'new', 'main', '--no-edit', '-m', 'described plan')
    const dangling = jj(
      repo,
      '--ignore-working-copy',
      'log',
      '--no-graph',
      '-r',
      'mutable() & empty() & description(exact:"") ~ working_copies()',
      '-T',
      'commit_id ++ "\\n"',
    )
      .split('\n')
      .filter(line => line.length > 0)

    const preview = await threads.danglingEmptyRevisions({ repoRoot: repo, abandon: false })
    expect(preview.map(revision => revision.commitId).sort()).toEqual(dangling.sort())
    expect(preview).toHaveLength(1)

    expect(await threads.danglingEmptyRevisions({ repoRoot: repo, abandon: true })).toHaveLength(1)
    expect(await threads.danglingEmptyRevisions({ repoRoot: repo, abandon: false })).toEqual([])
    expect((await threads.workingCopyChangedAt(repo)).has(thread.name)).toBe(true)
    expect(bookmarkTarget(repo).trim()).toBe('base')
    expect(jj(repo, '--ignore-working-copy', 'log', '--no-graph', '-r', 'description(substring:"described plan")', '-T', 'description')).toContain(
      'described plan',
    )
  })

  it('lists only threads-directory entries no workspace owns, even when a workspace folder was renamed', async () => {
    const live = await threads.provision(repo)
    const renamed = await threads.provision(repo)
    const directory = ThreadWorkspaceModel.defaultThreadsDirectory(repo)
    const movedPath = join(directory, 'thread-moved')
    execFileSync('mv', [renamed.path, movedPath])
    mkdirSync(join(directory, 'thread-forgotten'))
    writeFileSync(join(directory, 'stray.log'), 'log\n')
    writeFileSync(join(directory, '.metadata.json'), '{}')

    const names = (await threads.untrackedEntries(repo)).map(entry => entry.name).sort()
    expect(names).toEqual(['stray.log', 'thread-forgotten'])
    expect(names).not.toContain(live.name)

    await threads.removeUntrackedEntry({ repoRoot: repo, name: 'thread-forgotten' })
    expect(existsSync(join(directory, 'thread-forgotten'))).toBe(false)
    await expect(threads.removeUntrackedEntry({ repoRoot: repo, name: 'thread-moved' })).rejects.toThrow('belongs to a jj workspace')
    expect(existsSync(movedPath)).toBe(true)
  })
})
