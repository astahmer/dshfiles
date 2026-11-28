import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeJson, jsonValueSchema } from '../json.js'
import { withUnknownProperties } from '../schema.js'
import { parse } from 'yaml'
import { CORDIS_IDENTITY_DEPENDENCIES } from 'create-dshx/capabilities'
import { spawnOwnedProcess, stopOwnedProcess } from './owned-process.js'
import { ScratchProfileRuntime } from './scratch-profile.js'
import { seedRowsComposingNestedBundles, seedRowsSwappingNestedForks, type NestedForkSwap } from './seed-nested-rows.js'
import { BundleSuppliers } from './bundle-suppliers.js'

const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../')
const PROFILE_NAME = 'dshx-boot'
const BASE_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] as const
const ProfilePackage = withUnknownProperties({
  dependencies: Schema.Record(Schema.String, Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  dsh: withUnknownProperties({
    profile: withUnknownProperties({ bundles: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))) }),
  }),
})
const WorkspacePackage = withUnknownProperties({ packageManager: Schema.String })
const ProjectPackage = withUnknownProperties({ dsh: Schema.Unknown })
const NativeForkRecord = withUnknownProperties({ upstream: withUnknownProperties({ package: Schema.String }) })
const PnpmModules = withUnknownProperties({ packageManager: Schema.String, storeDir: Schema.String.check(Schema.isMinLength(1)) })
const SHARED_CORDIS_PACKAGES = Object.keys(CORDIS_IDENTITY_DEPENDENCIES)

export interface PreparedBootProfile {
  readonly homeRoot: string
  readonly profileRoot: string
  readonly profile: string
  readonly expectedBundles: readonly [string, ...string[]]
  dispose(): Promise<void>
}

export interface BootProfileBundle {
  readonly projectRoot: string
  readonly packageId: string
}

const runPnpm = async (profileRoot: string, homeRoot: string, args: readonly string[], timeoutMs: number): Promise<string> => {
  const environment: NodeJS.ProcessEnv = { ...process.env, DSH_HOME: homeRoot }
  delete environment.FORCE_COLOR
  const child = spawnOwnedProcess('pnpm', args, {
    cwd: profileRoot,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  const collect = (chunk: Buffer): void => {
    output = `${output}${chunk.toString('utf8')}`.slice(-8_192)
  }
  child.stdout?.on('data', collect)
  child.stderr?.on('data', collect)
  try {
    const status = await new Promise<number | null>((resolveStatus, reject) => {
      let settled = false
      const finish = (code: number | null): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.off('error', handleError)
        child.off('close', handleClose)
        resolveStatus(code)
      }
      const handleError = (error: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
      const handleClose = (code: number | null): void => finish(code)
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.off('error', handleError)
        child.off('close', handleClose)
        reject(new Error(`pnpm ${args[0] ?? 'command'} exceeded ${String(timeoutMs)}ms.`))
      }, timeoutMs)
      child.once('error', handleError)
      child.once('close', handleClose)
    })
    if (status !== 0) {
      // The cause (an unreachable git dependency, a lockfile mismatch) is in pnpm's last lines; without them the error is
      // a dead end. URLs are redacted and the scratch home is named, never printed.
      const tail = ScratchProfileRuntime.redactHostOutput(output.trim().split('\n').slice(-12).join('\n')).replaceAll(homeRoot, '[scratch-home]')
      throw new Error(`pnpm ${args[0] ?? 'command'} exited with code ${String(status)}.${tail === '' ? '' : `\n${tail}`}`)
    }
    return output.trim()
  } finally {
    await stopOwnedProcess(child)
  }
}

const pnpmPeerIdentity = (resolvedPath: string): string => resolvedPath.split(`${sep}.pnpm${sep}`)[1] ?? resolvedPath

/** A virtual store inside the repository but outside its root is a per-folder install from before the unified workspace. */
const staleNestedInstallRoot = (resolvedPath: string): string | undefined => {
  const storeIndex = resolvedPath.indexOf(`${sep}node_modules${sep}.pnpm${sep}`)
  if (storeIndex === -1) return undefined
  const installRoot = resolvedPath.slice(0, storeIndex)
  const fromWorkspace = relative(WORKSPACE_ROOT, installRoot)
  const insideWorkspace = fromWorkspace !== '' && !fromWorkspace.startsWith('..') && !fromWorkspace.startsWith(sep)
  return insideWorkspace ? installRoot : undefined
}

const assertSharedCordisIdentity = (projectRoot: string): void => {
  const projectRequire = createRequire(join(projectRoot, 'package.json'))
  const sdkRequire = createRequire(join(WORKSPACE_ROOT, 'tooling/dshx/packages/dshx/package.json'))
  for (const packageName of SHARED_CORDIS_PACKAGES) {
    let projectPath: string
    let sdkPath: string
    try {
      projectPath = projectRequire.resolve(packageName)
      sdkPath = sdkRequire.resolve(packageName)
    } catch (error) {
      throw new Error(`Boot checks cannot verify shared ${packageName} identity: ${error instanceof Error ? error.message : String(error)}.`)
    }
    const staleRoots = [...new Set([projectPath, sdkPath].flatMap(path => staleNestedInstallRoot(path) ?? []))]
    if (staleRoots.length > 0) {
      const folders = staleRoots.map(root => join(relative(WORKSPACE_ROOT, root), 'node_modules')).join(', ')
      throw new Error(
        `Boot checks resolved ${packageName} from a stale nested install (${folders}) left from before the unified workspace, which gives Cordis a second identity. Remove ${folders} and run "pnpm install" at the repository root.`,
      )
    }
    const projectIdentity = pnpmPeerIdentity(projectPath)
    const sdkIdentity = pnpmPeerIdentity(sdkPath)
    if (projectIdentity !== sdkIdentity) {
      throw new Error(
        `Boot checks found different ${packageName} peer identities for the plugin and DSHX SDK. Align cordis, cordis-plugin-include, and cordis-plugin-loader with the repository workspace overrides before booting.`,
      )
    }
  }
}

const installProfile = async (profileRoot: string, homeRoot: string, expectedPackageManager: string): Promise<void> => {
  const actualPackageManager = await runPnpm(profileRoot, homeRoot, ['--version'], 30_000)
  const expectedVersion = /^pnpm@(.+)$/.exec(expectedPackageManager)?.[1]
  if (expectedVersion === undefined || actualPackageManager !== expectedVersion) {
    throw new Error(`Boot profile requires ${expectedPackageManager}; pnpm resolved ${actualPackageManager || 'an unknown version'}.`)
  }
  await runPnpm(profileRoot, homeRoot, ['install', '--prefer-offline'], 180_000)
  const modulesSource = await readFile(join(profileRoot, 'node_modules/.modules.yaml'), 'utf8')
  const modules = Schema.decodeUnknownSync(PnpmModules)(parse(modulesSource))
  if (modules.packageManager !== expectedPackageManager) {
    throw new Error(`Boot profile store metadata uses ${modules.packageManager}; expected ${expectedPackageManager}.`)
  }
}

interface PrepareBootProfilesOptions {
  readonly additionalBundleIds?: readonly string[]
  readonly sourceProfileRoot?: string
  readonly includeSourceProfileBundles?: boolean
  /** The profile's own `cordis.patch.yml`, for Loader rows no bundle composes (e.g. the session-content index). */
  readonly cordisPatch?: string
  /**
   * Compose a native fork that has no Loader row of its own, and that no seed row names, in place of the upstream
   * package a seed row nests: the per-plugin boot of a preset-child fork the seed keeps on the stock package.
   */
  readonly swapNestedNativeForks?: boolean
}

/** The local forks a seed row can only compose by swapping their upstream package (see `swapNestedNativeForks`). */
const nestedForkSwaps = async (bundles: readonly BootProfileBundle[], seedPatch: string): Promise<NestedForkSwap[]> => {
  const swaps: NestedForkSwap[] = []
  for (const bundle of bundles) {
    if (seedRowsComposingNestedBundles(seedPatch, [bundle.packageId]) !== '') continue
    const ownPatch = await readFile(join(bundle.projectRoot, 'cordis.patch.yml'), 'utf8').catch(() => '')
    if (ownPatch.split(/\r?\n/u).some(line => line.startsWith('- '))) continue
    const record = await readFile(join(bundle.projectRoot, 'native-fork.json'), 'utf8').catch(() => undefined)
    if (record === undefined) continue
    const fork = Schema.decodeUnknownSync(NativeForkRecord)(decodeJson(jsonValueSchema, record))
    swaps.push({ packageId: bundle.packageId, upstreamPackage: fork.upstream.package })
  }
  return swaps
}

const prepareBootProfiles = async (
  localBundles: readonly [BootProfileBundle, ...BootProfileBundle[]],
  options: PrepareBootProfilesOptions = {},
): Promise<PreparedBootProfile> => {
  const sourceHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const sourceProfileRoot = options.sourceProfileRoot ?? join(sourceHome, 'profiles', 'web')
  const sourceManifest = Schema.decodeUnknownSync(ProfilePackage)(decodeJson(jsonValueSchema, await readFile(join(sourceProfileRoot, 'package.json'), 'utf8')))
  const pnpmWorkspace = await readFile(join(sourceProfileRoot, 'pnpm-workspace.yaml'))
  const workspaceManifest = Schema.decodeUnknownSync(WorkspacePackage)(
    decodeJson(jsonValueSchema, await readFile(join(WORKSPACE_ROOT, 'tooling/dshx/package.json'), 'utf8')),
  )
  const pinnedNode = (await readFile(join(WORKSPACE_ROOT, '.node-version'), 'utf8')).trim()
  if (pinnedNode !== '' && process.versions.node !== pinnedNode) {
    throw new Error(`Boot checks require repository Node ${pinnedNode}; current Node is ${process.versions.node}.`)
  }
  const [firstBundle, ...remainingBundles] = BundleSuppliers.withSuppliers({
    bundles: localBundles,
    manifestPath: bundle => join(bundle.projectRoot, 'package.json'),
    supplier: packageId => {
      const projectRoot = join(WORKSPACE_ROOT, 'plugins', packageId)
      return existsSync(join(projectRoot, 'package.json')) ? { projectRoot, packageId } : undefined
    },
  })
  if (firstBundle === undefined) throw new Error('A scratch profile needs at least one bundle.')
  const composedBundles: [BootProfileBundle, ...BootProfileBundle[]] = [firstBundle, ...remainingBundles]
  for (const bundle of composedBundles) {
    const projectManifest = Schema.decodeUnknownSync(ProjectPackage)(
      decodeJson(jsonValueSchema, await readFile(join(bundle.projectRoot, 'package.json'), 'utf8')),
    )
    if (typeof projectManifest.dsh !== 'object' || projectManifest.dsh === null || Array.isArray(projectManifest.dsh)) {
      throw new Error(`Cannot prepare a DSH boot profile for ${bundle.packageId}: package.json has no dsh bundle metadata.`)
    }
    assertSharedCordisIdentity(bundle.projectRoot)
  }

  const packageIds: [string, ...string[]] = [firstBundle.packageId, ...remainingBundles.map(bundle => bundle.packageId)]
  const additionalBundleIds = options.additionalBundleIds ?? []
  const expectedBundles: [string, ...string[]] = [packageIds[0], ...packageIds.slice(1), ...additionalBundleIds]
  if (new Set(expectedBundles).size !== expectedBundles.length) throw new Error('A scratch profile cannot contain duplicate bundle ids.')

  const homeRoot = await mkdtemp(join(tmpdir(), 'dshx-boot-profile-'))
  const profileRoot = join(homeRoot, 'profiles', PROFILE_NAME)
  let disposed = false
  try {
    await mkdir(profileRoot, { recursive: true })
    const localPackageIds = new Set(packageIds)
    const profileBundles = sourceManifest.dsh.profile.bundles.filter(bundleId => bundleId.startsWith('@dshfiles/'))
    if (options.includeSourceProfileBundles === true) {
      const missingLocalBundles = profileBundles.filter(bundleId => !localPackageIds.has(bundleId))
      if (missingLocalBundles.length > 0) {
        throw new Error(`The composed web boot is missing source bundles: ${missingLocalBundles.join(', ')}.`)
      }
    }
    const bundles =
      options.includeSourceProfileBundles === true ? [...new Set(sourceManifest.dsh.profile.bundles)] : [...new Set([...BASE_BUNDLES, ...expectedBundles])]
    // A registry bundle the scratch does not load is not installed either: a fresh install resolves it again, and one
    // whose source is gone (a deleted git repository) would fail every scratch boot that never asked for it.
    const unloaded = new Set(sourceManifest.dsh.profile.bundles.filter(bundleId => !bundles.includes(bundleId)))
    const dependencies = Object.fromEntries(
      Object.entries(sourceManifest.dependencies).filter(([name]) => !name.startsWith('@dshfiles/') && !unloaded.has(name)),
    )
    for (const bundle of composedBundles) dependencies[bundle.packageId] = `link:${resolve(bundle.projectRoot)}`
    const manifest = {
      name: 'dshx-boot-profile',
      version: '0.0.0',
      private: true,
      type: 'module',
      packageManager: workspaceManifest.packageManager,
      dependencies,
      dsh: { profile: { bundles } },
    }
    await writeFile(join(profileRoot, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    await writeFile(join(profileRoot, 'pnpm-workspace.yaml'), pnpmWorkspace)
    // A bundle composed as a preset child has no row of its own; the seed's row that composes it comes along.
    const seedPatchPath = join(WORKSPACE_ROOT, 'profiles/web/cordis.patch.yml')
    const seedPatch = existsSync(seedPatchPath) ? await readFile(seedPatchPath, 'utf8') : ''
    const seedRows = seedRowsComposingNestedBundles(seedPatch, packageIds)
    const forkRows = options.swapNestedNativeForks === true ? seedRowsSwappingNestedForks(seedPatch, await nestedForkSwaps(composedBundles, seedPatch)) : ''
    const cordisPatch = [options.cordisPatch, seedRows, forkRows].filter(part => part !== undefined && part.trim() !== '').join('\n')
    if (cordisPatch !== '') await writeFile(join(profileRoot, 'cordis.patch.yml'), `${cordisPatch}\n`)
    await installProfile(profileRoot, homeRoot, workspaceManifest.packageManager)
    return {
      homeRoot,
      profileRoot,
      profile: PROFILE_NAME,
      expectedBundles: options.includeSourceProfileBundles === true ? [bundles[0] ?? BASE_BUNDLES[0], ...bundles.slice(1)] : expectedBundles,
      async dispose() {
        if (disposed) return
        disposed = true
        await rm(homeRoot, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await rm(homeRoot, { recursive: true, force: true })
    throw error
  }
}

export const prepareBootProfile = async (projectRoot: string, packageId: string): Promise<PreparedBootProfile> =>
  prepareBootProfiles([{ projectRoot, packageId }])

export const prepareComposedBootProfile = async (
  localBundles: readonly [BootProfileBundle, ...BootProfileBundle[]],
  options: PrepareBootProfilesOptions = {},
): Promise<PreparedBootProfile> => prepareBootProfiles(localBundles, options)
