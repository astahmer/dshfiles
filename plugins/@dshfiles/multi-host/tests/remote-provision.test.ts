import { chmod, cp, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { sshLayer } from './fixtures/ssh-runtime.js'
import type { RemoteFacts } from '../src/remote-doctor.js'
import { RemoteProvision, type ProvisionOptions } from '../src/remote-provision.js'

const runEffect = <A, E>(effect: Effect.Effect<A, E, import('../src/ssh.js').Ssh>) => Effect.runPromise(Effect.provide(effect, sshLayer))

const options: ProvisionOptions = {
  remoteHome: '/Users/me/.dsh',
  checkoutPath: '/Users/me/dev/dshfiles',
  profile: 'web',
  dshVersion: '0.2.1-rc.2',
  nodeVersion: '22.23.3',
  repository: 'git@github.com:me/dshfiles.git',
}

const factsOf = ({ overrides = {} }: { readonly overrides?: Partial<RemoteFacts> } = {}): RemoteFacts => ({
  uname: 'Darwin arm64',
  osVersion: '26.5.1',
  user: 'me',
  home: '/Users/me',
  node: { path: '/Users/me/.nix-profile/bin/node', version: 'v22.23.3', resolved: '/nix/store/abc-nodejs-22.23.3/bin/node', nix: true },
  fnm: { path: '/opt/homebrew/bin/fnm', nodes: [] },
  dsh: { path: undefined, version: undefined },
  jj: { path: '/nix/store/jj/bin/jj', version: 'jj 0.45.1' },
  pnpm: { path: '/nix/store/pnpm/bin/pnpm', version: '12.3.4', globalVirtualStore: 'false' },
  launch: { files: [], port: undefined, pid: undefined },
  profile: { path: '~/.dsh/profiles/web', exists: false, pluginLinks: 0, coreVersion: undefined },
  checkout: {
    path: '/Users/me/dev/dshfiles',
    exists: false,
    installed: false,
    built: false,
    changeId: undefined,
    commitId: undefined,
    description: undefined,
    conflicts: 0,
    conflictedBookmarks: [],
    mainOrigin: undefined,
    parentCommitId: undefined,
    revisionCommitId: undefined,
  },
  ...overrides,
})

const readyFacts = (): RemoteFacts => ({
  ...factsOf(),
  node: {
    path: '/Users/me/Library/Application Support/fnm/node-versions/v22.23.3/installation/bin/node',
    version: 'v22.23.3',
    resolved: '/Users/me/.../node',
    nix: false,
  },
  fnm: {
    path: '/opt/homebrew/bin/fnm',
    nodes: [{ version: 'v22.23.3', path: '/Users/me/Library/Application Support/fnm/node-versions/v22.23.3/installation/bin/node' }],
  },
  dsh: { path: '/Users/me/.local/share/pnpm/bin/dsh', version: '0.2.1-rc.2' },
  launch: { files: ['/Users/me/.dsh/plugins/multi-host/launch.json'], port: 64684, pid: 31838 },
  profile: { path: '~/.dsh/profiles/web', exists: true, pluginLinks: 52, coreVersion: '0.2.1-rc.2' },
  checkout: {
    ...factsOf().checkout,
    exists: true,
    installed: true,
    built: true,
    changeId: 'abc',
    commitId: 'def456',
    description: 'feat(multi-host): x',
    conflicts: 0,
    conflictedBookmarks: [],
    mainOrigin: 'def456',
  },
})

describe('provision planning', () => {
  test('a bare machine plans every step and blocks the ones that need an official Node or a checkout', () => {
    const plan = RemoteProvision.plan({ facts: factsOf(), options })
    expect(plan.map(step => [step.id, step.state])).toEqual([
      ['node', 'pending'],
      ['checkout', 'pending'],
      ['install', 'blocked'],
      ['build', 'blocked'],
      ['cli', 'blocked'],
      ['profile', 'blocked'],
      ['runtime', 'blocked'],
    ])
    expect(plan[0]?.commands[0]).toContain("( '/opt/homebrew/bin/fnm' install '22.23.3' )")
    expect(plan[1]?.commands[0]).toBe("'/nix/store/jj/bin/jj' git clone 'git@github.com:me/dshfiles.git' '/Users/me/dev/dshfiles'")
  })

  test('an unknown checkout path blocks the checkout instead of cloning into an empty target', () => {
    const plan = RemoteProvision.plan({ facts: factsOf(), options: { ...options, checkoutPath: '' } })
    const checkout = plan.find(step => step.id === 'checkout')
    expect(checkout?.state).toBe('blocked')
    expect(checkout?.commands).toEqual([])
    expect(checkout?.reason).toContain('checkoutPath')
  })

  test('a ready machine plans nothing to do', () => {
    const plan = RemoteProvision.plan({ facts: readyFacts(), options })
    expect(plan.every(step => step.state === 'done')).toBe(true)
  })

  test('runs commands with the official node first on PATH and the checkout as the directory', () => {
    const facts: RemoteFacts = {
      ...factsOf(),
      fnm: { path: '/opt/homebrew/bin/fnm', nodes: [{ version: 'v22.23.3', path: '/Users/me/fnm/v22.23.3/bin/node' }] },
      checkout: { ...factsOf().checkout, exists: true, installed: false, built: false },
    }
    const plan = RemoteProvision.plan({ facts, options })
    const install = plan.find(step => step.id === 'install')
    expect(install?.state).toBe('pending')
    expect(install?.commands[0]).toContain("cd '/Users/me/dev/dshfiles'")
    expect(install?.commands[0]).toContain('pnpm install --frozen-lockfile')
    expect(install?.commands[0]).toContain("PATH='/Users/me/fnm/v22.23.3/bin'")
  })

  test('a build writes its output to a remote log and returns only the tail with the exit status', () => {
    const facts: RemoteFacts = { ...readyFacts(), checkout: { ...readyFacts().checkout, built: false } }
    const build = RemoteProvision.plan({ facts, options }).find(step => step.id === 'build')
    expect(build?.state).toBe('pending')
    expect(build?.commands[0]).toContain("> '/Users/me/.dsh/logs/provision-build.log' 2>&1")
    expect(build?.commands[0]).toContain("tail -c 12000 '/Users/me/.dsh/logs/provision-build.log'")
    expect(build?.commands[0]).toMatch(/exit "\$status"$/u)
  })

  test('a checkout on top of the requested bookmark is done once the bookmark resolves to its parent commit', () => {
    const facts: RemoteFacts = {
      ...readyFacts(),
      checkout: { ...readyFacts().checkout, commitId: 'aaa111', parentCommitId: 'def456', revisionCommitId: 'def456', mainOrigin: 'def456' },
    }
    const checkout = RemoteProvision.plan({ facts, options: { ...options, revision: 'main' } }).find(step => step.id === 'checkout')
    expect(checkout?.state).toBe('done')
  })

  test('a checkout behind the requested bookmark fetches and moves onto it', () => {
    const facts: RemoteFacts = {
      ...readyFacts(),
      checkout: { ...readyFacts().checkout, commitId: 'aaa111', parentCommitId: 'old000', revisionCommitId: 'def456' },
    }
    const checkout = RemoteProvision.plan({ facts, options: { ...options, revision: 'main' } }).find(step => step.id === 'checkout')
    expect(checkout?.state).toBe('pending')
    expect(checkout?.commands).toEqual([
      "'/nix/store/jj/bin/jj' -R '/Users/me/dev/dshfiles' git fetch",
      "'/nix/store/jj/bin/jj' -R '/Users/me/dev/dshfiles' new 'main'",
    ])
  })

  test('profile sync and the runtime start both target the requested DSH home', () => {
    const facts: RemoteFacts = { ...readyFacts(), profile: { ...readyFacts().profile, exists: false }, launch: { files: [], port: undefined, pid: undefined } }
    const plan = RemoteProvision.plan({ facts, options: { ...options, remoteHome: '/Users/me/dsh-mh' } })
    expect(plan.find(step => step.id === 'profile')?.commands[0]).toContain("DSH_HOME='/Users/me/dsh-mh' node scripts/profile-sync.ts")
    expect(plan.find(step => step.id === 'runtime')?.commands[0]).toContain("DSH_HOME='/Users/me/dsh-mh' ")
  })

  test('a stale profile core plans a resync even when the profile exists', () => {
    const facts: RemoteFacts = { ...readyFacts(), profile: { path: '~/.dsh/profiles/web', exists: true, pluginLinks: 52, coreVersion: '0.2.0-rc.2' } }
    const profile = RemoteProvision.plan({ facts, options }).find(step => step.id === 'profile')
    expect(profile?.state).toBe('pending')
    expect(profile?.commands[0]).toContain('profile-sync.ts --profile')
  })

  test('the CLI install keeps pnpm globals out of the shared virtual store a global dsh cannot run from', () => {
    const facts: RemoteFacts = { ...readyFacts(), dsh: { path: undefined, version: undefined } }
    const cli = RemoteProvision.plan({ facts, options }).find(step => step.id === 'cli')
    expect(cli?.state).toBe('pending')
    expect(cli?.commands[0]).toContain('pnpm add -g --config.enableGlobalVirtualStore=false')
    expect(cli?.commands[0]).toContain('@deepseek-ai/dsh@0.2.1-rc.2')
  })
})

describe('provision runs', () => {
  test('dryRun executes nothing and returns the steps that still need work', async () => {
    const run = await runEffect(
      RemoteProvision.run({
        sshTarget: 'example',
        facts: factsOf(),
        options,
        steps: ['node', 'checkout', 'install'],
        confirm: 'all',
        dryRun: true,
      }),
    )
    expect(run.executed).toEqual([])
    expect(run.remaining).toEqual(['node', 'checkout', 'install'])
  })

  test('an already-satisfied step is skipped rather than run', async () => {
    const run = await runEffect(
      RemoteProvision.run({
        sshTarget: 'example',
        facts: readyFacts(),
        options,
        steps: ['runtime'],
        confirm: 'all',
        dryRun: false,
      }),
    )
    expect(run.executed).toEqual([{ id: 'runtime', ok: true, state: 'skipped', detail: expect.any(String), stdout: '', stderr: '' }])
    expect(run.remaining).toEqual([])
  })

  test('a blocked step stops the run before any command is attempted', async () => {
    const run = await runEffect(
      RemoteProvision.run({
        sshTarget: 'example',
        facts: factsOf(),
        options,
        steps: ['install'],
        confirm: 'all',
        dryRun: false,
      }),
    )
    expect(run.executed.map(result => result.state)).toEqual(['blocked'])
    expect(run.executed[0]?.detail).toBe('the checkout is missing')
  })
})

describe('provision runs over ssh', () => {
  const originalPath = process.env.PATH
  let root = ''

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'multi-host-provision-')))
    const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-ssh.mjs')
    await cp(fixture, join(root, 'fake-ssh.mjs'))
    await writeFile(join(root, 'ssh'), `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'fake-ssh.mjs')}" "$@"\n`)
    await chmod(join(root, 'ssh'), 0o755)
    process.env.PATH = `${root}:${originalPath ?? ''}`
  })

  afterAll(async () => {
    process.env.PATH = originalPath
    delete process.env.FAKE_SSH_FORCE_STDOUT_BYTES
    await rm(root, { recursive: true, force: true })
  })

  test('a step whose output overflows the ssh limit says so instead of an unknown exit', async () => {
    process.env.FAKE_SSH_FORCE_STDOUT_BYTES = String(200 * 1024)
    const run = await runEffect(RemoteProvision.run({ sshTarget: 'example', facts: factsOf(), options, steps: ['node'], confirm: 'next', dryRun: false }))
    delete process.env.FAKE_SSH_FORCE_STDOUT_BYTES
    expect(run.executed.map(result => [result.id, result.ok, result.state])).toEqual([['node', false, 'failed']])
    expect(run.executed[0]?.detail).toContain('output limit')
  })

  test('a failed CLI step carries the virtual-store recovery a person can run on that machine', async () => {
    process.env.FAKE_SSH_FORCE_STDERR = 'ERR_PNPM_FETCH_404'
    const facts: RemoteFacts = { ...readyFacts(), dsh: { path: '/Users/me/.local/share/pnpm/bin/dsh', version: '0.2.0-rc.2' } }
    const run = await runEffect(RemoteProvision.run({ sshTarget: 'example', facts, options, steps: ['cli'], confirm: 'next', dryRun: false }))
    delete process.env.FAKE_SSH_FORCE_STDERR
    expect(run.executed.map(result => [result.id, result.ok, result.state])).toEqual([['cli', false, 'failed']])
    expect(run.executed[0]?.hint).toContain('pnpm add -g --config.enableGlobalVirtualStore=false @deepseek-ai/dsh@0.2.1-rc.2')
    expect(run.executed[0]?.hint).toContain("Cannot find package 'zod'")
  })
})
