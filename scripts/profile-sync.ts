import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import * as Schema from 'effect/Schema'
// The dshx source, not its dist: this runs on checkouts where dshx is not built yet.
import { BundleFreshness } from '../tooling/dshx/packages/dshx/src/repository/bundle-freshness.ts'
import { BundleSuppliers } from '../tooling/dshx/packages/dshx/src/project/bundle-suppliers.ts'
import { ScriptJson } from './json.ts'
import { Preflight } from './dsh-compat/preflight.mjs'

/**
 * Link owned bundles into a DSH profile and install it. The single reconciler for profiles: `pnpm profile:sync`, the
 * nixfiles activation, the `dsh web` supervisor (before every start) and `dshx checkout sync` all run this file.
 *
 * `pnpm add <path>` cannot express a local bundle (see AGENTS.md), so this declares `link:` dependencies and the bundle
 * list in the profile manifest, then runs `pnpm install` there.
 *
 * A profile with a seed (`profiles/<name>/`) is reconciled from it: missing seed files are copied in, the seed's
 * dependencies (relative links resolved against the seed folder) and bundles are applied, entries a previous sync
 * managed and the seed dropped are removed unless the user changed them, `@dshfiles/*` rows are exactly the seed's, the
 * marked Cordis region is restored, and the install is checked. Missing local links on an unchanged install are repaired
 * without running `pnpm install`.
 * Every other entry is the user's and stays. Without a seed the profile gets every owned bundle; `--bundle` adds or
 * refreshes the named bundles with the owned bundles their client keeps external, and leaves the other rows alone. Writes happen under DSH's `package.json.lock` and are
 * atomic.
 */

const repositoryRoot = join(import.meta.dirname, '..')
const packagesRoot = join(repositoryRoot, 'plugins/@dshfiles')
const lockWaitMs = 120_000
const installTimeoutMs = process.platform === 'win32' ? 600_000 : 180_000
const stateFilename = '.dshfiles-profile-sync.json'
const legacyStateFilename = '.nixfiles-managed-plugins.json'
const patchStart = '# BEGIN NIX-MANAGED DSH PLUGINS'
const patchEnd = '# END NIX-MANAGED DSH PLUGINS'
const seededFiles = ['package.json', 'cordis.patch.yml', 'pnpm-workspace.yaml']

const profileManifestSchema = Schema.StructWithRest(
  Schema.Struct({
    dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    dsh: Schema.optionalKey(
      Schema.StructWithRest(
        Schema.Struct({
          profile: Schema.optionalKey(
            Schema.StructWithRest(Schema.Struct({ bundles: Schema.optionalKey(Schema.Array(Schema.String)) }), [Schema.Record(Schema.String, Schema.Unknown)]),
          ),
        }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)
const seedManifestSchema = Schema.StructWithRest(
  Schema.Struct({
    dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    dsh: Schema.Struct({ profile: Schema.Struct({ bundles: Schema.Array(Schema.String) }) }),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)
const syncStateSchema = Schema.Struct({
  dependencies: Schema.Record(Schema.String, Schema.String),
  bundles: Schema.Array(Schema.String),
  installedManifestHash: Schema.optionalKey(Schema.String),
  /** Top-level row ids the seed's managed region declared at the last sync: a row with one of them is the seed's. */
  regionRowIds: Schema.optionalKey(Schema.Array(Schema.String)),
})
type SyncState = Schema.Schema.Type<typeof syncStateSchema>
type ProfileManifest = Schema.Schema.Type<typeof profileManifestSchema>

const readJson = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, path: string): S['Type'] => ScriptJson.decodeJson(schema, readFileSync(path, 'utf8'))
const normalizedManifest = (manifest: ProfileManifest) => ({
  ...manifest,
  dependencies: manifest.dependencies ?? {},
  dsh: {
    ...manifest.dsh,
    profile: { ...manifest.dsh?.profile, bundles: manifest.dsh?.profile?.bundles ?? [] },
  },
})
const errorSchema = Schema.Struct({ code: Schema.String })
const errorCode = (error: unknown): string | undefined => {
  const parsed = ScriptJson.decodeUnknownSafe(errorSchema, error)
  return parsed.success ? parsed.data.code : undefined
}
const isOwned = (name: string): boolean => name.startsWith('@dshfiles/')
const sha256 = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex')
const log = (message: string): void => console.log(`profile-sync: ${message}`)

const { values } = parseArgs({
  options: {
    profile: { type: 'string', default: 'probe' },
    home: { type: 'string' },
    seed: { type: 'string' },
    bundle: { type: 'string', multiple: true },
    'dry-run': { type: 'boolean', default: false },
  },
})
const dshHome = resolve(values.home ?? (process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')))
const profileDirectory = join(dshHome, 'profiles', values.profile)
const manifestPath = join(profileDirectory, 'package.json')
const seedDirectory = resolve(values.seed ?? join(repositoryRoot, 'profiles', values.profile))
const seedManifestPath = join(seedDirectory, 'package.json')
const dryRun = values['dry-run']

const holderExited = (record: string): boolean => {
  const processId = Number.parseInt(record.split('\n')[0] ?? '', 10)
  if (!Number.isInteger(processId)) return false
  try {
    process.kill(processId, 0)
    return false
  } catch (error) {
    return errorCode(error) === 'ESRCH'
  }
}

const readLockRecord = (lockPath: string): string | undefined => {
  try {
    return readFileSync(lockPath, 'utf8')
  } catch {
    return undefined
  }
}

/** Same protocol as DSH's `@deepseek-ai/dsh-atomic-write`: a `wx` sibling holding the PID, taken over once that PID is gone. */
const takeOverExitedLock = (lockPath: string): boolean => {
  const record = readLockRecord(lockPath)
  if (record === undefined || !holderExited(record)) return false
  const claimPath = `${lockPath}.takeover-${sha256(record).slice(0, 16)}`
  let claimDescriptor: number
  try {
    claimDescriptor = openSync(claimPath, 'wx', 0o600)
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false
    throw error
  }
  try {
    writeSync(claimDescriptor, `${process.pid}\n`)
    closeSync(claimDescriptor)
    if (readLockRecord(lockPath) !== record || !holderExited(record)) return false
    rmSync(lockPath, { force: true })
    return true
  } finally {
    rmSync(claimPath, { force: true })
  }
}

const withProfileLock = async <T>(work: () => Promise<T>): Promise<T> => {
  const lockPath = `${manifestPath}.lock`
  const deadline = Date.now() + lockWaitMs
  let delayMs = 20
  while (true) {
    let lockDescriptor: number
    try {
      lockDescriptor = openSync(lockPath, 'wx', 0o600)
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
      if (takeOverExitedLock(lockPath)) continue
      if (Date.now() >= deadline) throw new Error(`timed out waiting for the DSH profile lock ${lockPath}`)
      await sleep(delayMs)
      delayMs = Math.min(delayMs * 2, 200)
      continue
    }
    try {
      writeSync(lockDescriptor, `${process.pid}\n`)
      closeSync(lockDescriptor)
    } catch (error) {
      rmSync(lockPath, { force: true })
      throw error
    }
    break
  }
  try {
    return await work()
  } finally {
    rmSync(lockPath, { force: true })
  }
}

const atomicWrite = (path: string, content: string): void => {
  const mode = existsSync(path) ? statSync(path).mode & 0o7777 : 0o600
  const temporaryPath = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}`)
  try {
    const descriptor = openSync(temporaryPath, 'wx', mode)
    try {
      fchmodSync(descriptor, mode)
      writeSync(descriptor, content)
    } finally {
      closeSync(descriptor)
    }
    renameSync(temporaryPath, path)
  } finally {
    rmSync(temporaryPath, { force: true })
  }
}

const signalGroup = (processGroupId: number, signal: NodeJS.Signals): void => {
  if (process.platform === 'win32') {
    // taskkill /T reaches the whole tree. Without /F it only asks (console processes usually ignore that), so the
    // SIGTERM stage stays graceful and the SIGKILL that follows forces it; the caller waits for the exit either way.
    const force = signal === 'SIGKILL' ? ['/F'] : []
    spawn('taskkill', ['/PID', String(processGroupId), '/T', ...force], { stdio: 'ignore', windowsHide: true }).once('error', () => undefined)
    return
  }
  try {
    process.kill(-processGroupId, signal)
  } catch (error) {
    if (errorCode(error) !== 'ESRCH') throw error
  }
}

const modulesDirectory = join(profileDirectory, 'node_modules')
const missingLinkedDependencies = (dependencies: Readonly<Record<string, string>>): [name: string, spec: string][] =>
  Object.entries(dependencies).filter(([name, spec]) => spec.startsWith('link:') && !existsSync(join(modulesDirectory, name, 'package.json')))

const assertLinkedDependencies = (dependencies: Readonly<Record<string, string>>, action: string): void => {
  const stillMissing = missingLinkedDependencies(dependencies).map(([name]) => name)
  if (stillMissing.length > 0) {
    throw new Error(`Local dependencies still missing after ${action}: ${stillMissing.join(', ')}. Check their declared sources and rerun profile sync.`)
  }
}

const linkedPackageSchema = Schema.Struct({ name: Schema.String })
const requireDirectory = (directory: string): void => {
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Cannot repair local links through ${directory}; check the profile's install layout before running pnpm install manually.`)
  }
}

const repairMissingLinks = (missing: readonly [name: string, spec: string][]): void => {
  // Repeat installs can skip a missing link, while bypassing that shortcut can let pnpm rebuild all of node_modules
  // after a layout change, even with a frozen lockfile. For a previously installed manifest, only recreate absent links.
  requireDirectory(profileDirectory)
  requireDirectory(modulesDirectory)
  const links = missing.map(([name, spec]) => {
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) {
      throw new Error(`Cannot repair an invalid package name ${JSON.stringify(name)}; check the profile manifest.`)
    }
    const destination = join(modulesDirectory, name)
    requireDirectory(dirname(destination))
    if (lstatSync(destination, { throwIfNoEntry: false }) !== undefined) {
      throw new Error(`Cannot repair ${name}: ${destination} already exists. Inspect that entry and the declared source before retrying.`)
    }
    const source = resolve(profileDirectory, spec.slice('link:'.length))
    const sourceManifest = join(source, 'package.json')
    if (!statSync(sourceManifest, { throwIfNoEntry: false })?.isFile() || readJson(linkedPackageSchema, sourceManifest).name !== name) {
      throw new Error(`Cannot repair ${name}: ${sourceManifest} does not declare ${name}. Check the declared link source before retrying.`)
    }
    return { source, destination }
  })
  for (const { source, destination } of links) symlinkSync(source, destination, 'junction')
}

// pnpm leads its own process group so a timeout also reaches the children it spawns.
const installProfile = async (dependencies: Readonly<Record<string, string>>): Promise<void> => {
  const startedAt = Date.now()
  log(`pnpm install in ${profileDirectory}`)
  // The reconciler edits the manifest on purpose; CI=true would otherwise make pnpm refuse to update the lockfile.
  // On Windows pnpm is a .cmd shim, which Node only spawns through a shell.
  const child = spawn('pnpm', ['install', '--prefer-offline', '--no-frozen-lockfile'], {
    cwd: profileDirectory,
    stdio: 'inherit',
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32',
  })
  const exited = new Promise<number | null>((resolveExit, rejectExit) => {
    child.once('error', rejectExit)
    child.once('exit', (code, signal) => resolveExit(signal === null ? code : null))
  })
  let timer: NodeJS.Timeout | undefined
  const timedOut = new Promise<'timeout'>(resolveTimeout => {
    timer = setTimeout(() => resolveTimeout('timeout'), installTimeoutMs)
  })
  const outcome = await Promise.race([exited, timedOut])
  clearTimeout(timer)
  if (outcome === 'timeout' && child.pid !== undefined) {
    signalGroup(child.pid, 'SIGTERM')
    await sleep(5_000)
    signalGroup(child.pid, 'SIGKILL')
    await exited
    throw new Error(`pnpm install exceeded ${installTimeoutMs / 1000}s`)
  }
  if (outcome !== 0) throw new Error(`pnpm install failed with status ${String(outcome)}`)
  assertLinkedDependencies(dependencies, 'pnpm install')
  log(`installed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
}

const countOccurrences = (text: string, needle: string): number => text.split(needle).length - 1

/**
 * DSH creates a new profile's patch as an empty flow sequence (`[]`), before the seed can be copied. Block rows after
 * that root are a second YAML document to js-yaml, so the profile cannot load (2026-11: `end of the stream or a document
 * separator is expected`). Once the file holds block rows, the empty root carries nothing: drop it.
 */
const withoutEmptyRoot = (text: string): string => (/^- /m.test(text) && /^\[\][ \t]*$/m.test(text) ? text.replace(/^\[\][ \t]*\n?/gm, '') : text)

type PatchRow = { readonly text: string; readonly id: string | undefined }

const unquoted = (value: string): string => (/^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value)
const rowIdPattern = /^(?:- |  )id:[ \t]*('[^']*'|"[^"]*"|[^\s#]+)/

/**
 * The top-level rows of a block-sequence patch, as written. A row runs from its `- ` line through the indented and
 * blank lines after it, and ends at the next line in column 0 (a row or a comment), so nested lists and block scalars
 * stay whole. Its id is `id:` on the dash line or a key indented two spaces; nested `- id:` children are not rows.
 */
const patchRows = (text: string): readonly PatchRow[] => {
  const rows: string[][] = []
  let current: string[] | undefined
  for (const line of text.split('\n')) {
    if (line === '-' || line.startsWith('- ')) rows.push((current = [line]))
    else if (current !== undefined && (line.trim() === '' || /^[ \t]/.test(line))) current.push(line)
    else current = undefined
  }
  return rows.map(lines => {
    while (lines.at(-1)?.trim() === '') lines.pop()
    const idLine = lines.find((line, index) => (index === 0 ? line.startsWith('- id:') : line.startsWith('  id:')))
    const id = idLine === undefined ? undefined : rowIdPattern.exec(idLine)?.[1]
    return { text: `${lines.join('\n')}\n`, id: id === undefined ? undefined : unquoted(id) }
  })
}

const regionOf = (text: string): string | undefined => {
  if (countOccurrences(text, patchStart) !== 1 || countOccurrences(text, patchEnd) !== 1) return undefined
  const start = text.indexOf(patchStart)
  const end = text.indexOf(patchEnd, start)
  return end < 0 ? undefined : text.slice(start, end + patchEnd.length)
}

/** The ids of the rows a seed's managed region declares, recorded so a later sync knows which rows were the seed's. */
const seedRegionRowIds = (source: string): readonly string[] =>
  [...new Set(patchRows(regionOf(source) ?? '').flatMap(row => (row.id === undefined ? [] : [row.id])))].sort()

const keptHeader = '# Rows saved inside the managed region, moved here by profile-sync: it rewrites only that region.'
const duplicateHeader = (id: string): string =>
  `# profile-sync: this copy of ${id} was saved inside the managed region, but the profile declares ${id} outside it too:`

type ReconciledPatch = {
  readonly patch: string
  /** Ids (or first lines) of rows found inside the region, which the seed does not own, moved below the region. */
  readonly kept: readonly string[]
  /** Ids of such rows the profile already declares outside the region, kept only as a comment. */
  readonly duplicates: readonly string[]
}

/**
 * The Cordis region between the markers is the seed's; everything around it stays local. DSH's Settings append a row
 * at the end of the patch, which is inside the region when the region ends the file, so replacing the region wholesale
 * dropped those rows (2026-11-18: every MCP server and the UI preferences of a profile). A region row the seed owns —
 * its id is in this seed's region or the previous one's — is replaced; any other row is moved below the region.
 */
const reconciledPatch = (target: string, source: string, previousRegionRowIds: readonly string[]): ReconciledPatch => {
  const reconciled = reconciledRegion(target, source, previousRegionRowIds)
  return { ...reconciled, patch: withoutEmptyRoot(reconciled.patch) }
}

const reconciledRegion = (target: string, source: string, previousRegionRowIds: readonly string[]): ReconciledPatch => {
  const region = regionOf(source)
  if (region === undefined) return { patch: target, kept: [], duplicates: [] }
  const starts = countOccurrences(target, patchStart)
  const ends = countOccurrences(target, patchEnd)
  if (starts === 1 && ends === 1) {
    const start = target.indexOf(patchStart)
    const end = target.indexOf(patchEnd, start) + patchEnd.length
    const before = target.slice(0, start)
    const after = target.slice(end)
    const seedRows = patchRows(region)
    const seedIds = new Set([...previousRegionRowIds, ...seedRows.flatMap(row => (row.id === undefined ? [] : [row.id]))])
    const seedTexts = new Set(seedRows.map(row => row.text))
    const outsideRows = patchRows(`${before}\n${after}`)
    const outsideIds = new Set(outsideRows.flatMap(row => (row.id === undefined ? [] : [row.id])))
    const outsideTexts = new Set(outsideRows.map(row => row.text))
    const kept: PatchRow[] = []
    const duplicates: { readonly id: string; readonly text: string }[] = []
    for (const row of patchRows(target.slice(start, end))) {
      if (row.id === undefined ? seedTexts.has(row.text) : seedIds.has(row.id)) continue
      if (outsideTexts.has(row.text)) continue
      if (row.id !== undefined && outsideIds.has(row.id)) duplicates.push({ id: row.id, text: row.text })
      else kept.push(row)
    }
    const keptBlock =
      kept.length === 0
        ? ''
        : `\n\n${keptHeader}\n${kept
            .map(row => row.text)
            .join('')
            .trimEnd()}`
    const duplicateBlock = duplicates.map(row => `\n\n${duplicateHeader(row.id)}\n${row.text.trimEnd().replace(/^/gm, '# ').replace(/^# $/gm, '#')}`).join('')
    return {
      patch: `${before}${region}${keptBlock}${duplicateBlock}${after}`,
      kept: kept.map(row => row.id ?? row.text.split('\n', 1)[0] ?? row.text),
      duplicates: duplicates.map(row => row.id),
    }
  }
  if (starts > 0 || ends > 0) throw new Error(`${join(profileDirectory, 'cordis.patch.yml')} has an incomplete managed Cordis region`)
  const legacyRegion = region.replace(`${patchStart}\n`, '').replace(`\n${patchEnd}`, '')
  if (target.includes(legacyRegion)) return { patch: target.replace(legacyRegion, () => region), kept: [], duplicates: [] }
  if (target.includes('id: dshfiles-multi-host')) return { patch: target, kept: [], duplicates: [] }
  return { patch: `${target.trimEnd()}\n\n${region}\n`, kept: [], duplicates: [] }
}

const resolveLocalSpec = (spec: string): string => {
  const protocol = ['link:', 'file:'].find(prefix => spec.startsWith(prefix))
  if (protocol === undefined) return spec
  const target = spec.slice(protocol.length)
  return isAbsolute(target) ? spec : `${protocol}${resolve(seedDirectory, target)}`
}

const copyIfMissing = (source: string, target: string): void => {
  if (!existsSync(source)) return
  try {
    lstatSync(target)
    return
  } catch {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    copyFileSync(source, target, constants.COPYFILE_EXCL)
    chmodSync(target, 0o600)
    log(`seeded ${target}`)
  }
}

const readState = (): SyncState | undefined => {
  for (const filename of [stateFilename, legacyStateFilename]) {
    const path = join(profileDirectory, filename)
    if (existsSync(path)) return readJson(syncStateSchema, path)
  }
  return undefined
}

const syncSeededProfile = async (): Promise<void> => {
  const seed = readJson(seedManifestSchema, seedManifestPath)
  const desiredDependencies = Object.fromEntries(Object.entries(seed.dependencies ?? {}).map(([name, spec]) => [name, resolveLocalSpec(spec)]))
  const desiredBundles = seed.dsh.profile.bundles
  for (const name of desiredBundles.filter(isOwned)) {
    const specifier = desiredDependencies[name]
    if (specifier === undefined || !specifier.startsWith('link:')) throw new Error(`Seed ${seedManifestPath} lists bundle ${name} without a link: dependency.`)
    const directory = specifier.slice('link:'.length)
    if (!existsSync(join(directory, 'cordis.patch.yml'))) throw new Error(`Seed bundle ${name} links to ${directory}, which is not an owned bundle.`)
  }

  if (!dryRun) {
    for (const filename of seededFiles) copyIfMissing(join(seedDirectory, filename), join(profileDirectory, filename))
    copyIfMissing(join(seedDirectory, 'ai-accounts.json'), join(dshHome, 'plugins/ai-accounts/accounts.json'))
  }
  if (!existsSync(manifestPath)) throw new Error(`Profile ${values.profile} has no package.json at ${manifestPath}.`)

  await withProfileLock(async () => {
    const currentText = readFileSync(manifestPath, 'utf8')
    const manifest = normalizedManifest(ScriptJson.decodeJson(profileManifestSchema, currentText))
    const previous = readState()

    const dependencies = { ...manifest.dependencies }
    for (const [name, spec] of Object.entries(previous?.dependencies ?? {})) {
      if (!Object.hasOwn(desiredDependencies, name) && dependencies[name] === spec) delete dependencies[name]
    }
    for (const name of Object.keys(dependencies)) {
      if (isOwned(name) && !Object.hasOwn(desiredDependencies, name)) delete dependencies[name]
    }
    Object.assign(dependencies, desiredDependencies)
    const stale = (name: string): boolean => !desiredBundles.includes(name) && (isOwned(name) || (previous?.bundles.includes(name) ?? false))
    const keptBundles = manifest.dsh.profile.bundles.filter(name => !stale(name))
    const bundles = [...keptBundles, ...desiredBundles.filter(name => !keptBundles.includes(name))]
    const next = { ...manifest, dependencies, dsh: { ...manifest.dsh, profile: { ...manifest.dsh.profile, bundles } } }
    const nextText = `${JSON.stringify(next, null, 2)}\n`
    const nextHash = sha256(nextText)

    const patchPath = join(profileDirectory, 'cordis.patch.yml')
    const seedPatchPath = join(seedDirectory, 'cordis.patch.yml')
    const currentPatch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : undefined
    const seedPatch = existsSync(seedPatchPath) ? readFileSync(seedPatchPath, 'utf8') : undefined
    const regionRowIds = seedPatch === undefined ? (previous?.regionRowIds ?? []) : seedRegionRowIds(seedPatch)
    const reconciled =
      currentPatch !== undefined && seedPatch !== undefined ? reconciledPatch(currentPatch, seedPatch, previous?.regionRowIds ?? []) : undefined
    const nextPatch = reconciled?.patch ?? currentPatch
    const regionRowIdsCurrent = JSON.stringify(previous?.regionRowIds ?? null) === JSON.stringify(regionRowIds)

    const added = bundles.filter(name => !manifest.dsh.profile.bundles.includes(name))
    const removed = manifest.dsh.profile.bundles.filter(name => !bundles.includes(name))
    const manifestChanged = nextText !== currentText
    // Whether the install is still on disk: every dependency linked under node_modules. pnpm 10 writes no
    // node_modules/.modules.yaml for a profile of links alone, so that file cannot stand for an install.
    const missingLinks = missingLinkedDependencies(dependencies)
    const otherDependenciesPresent = Object.entries(dependencies).every(([name, spec]) => spec.startsWith('link:') || existsSync(join(modulesDirectory, name)))
    const unchangedInstall = !manifestChanged && previous?.installedManifestHash === nextHash
    const repairLinks = unchangedInstall && missingLinks.length > 0
    const installNeeded = !unchangedInstall || !otherDependenciesPresent || missingLinks.length > 0
    const state: SyncState = {
      dependencies: desiredDependencies,
      bundles: desiredBundles,
      installedManifestHash: previous?.installedManifestHash,
      regionRowIds,
    }
    const stateText = (value: SyncState): string => `${JSON.stringify(value, null, 2)}\n`
    const statePath = join(profileDirectory, stateFilename)

    if (!manifestChanged && !installNeeded && nextPatch === currentPatch && regionRowIdsCurrent && existsSync(statePath)) {
      log(`profile ${values.profile} is up to date with ${seedDirectory}`)
      return
    }
    log(`profile ${values.profile}: reconciling from ${seedDirectory}`)
    for (const name of added) console.log(`  + ${name}`)
    for (const name of removed) console.log(`  - ${name}`)
    if (nextPatch !== currentPatch) console.log('  ~ cordis.patch.yml managed region')
    const kept = reconciled?.kept ?? []
    if (kept.length > 0) {
      const rows = `${kept.length} row${kept.length === 1 ? '' : 's'}`
      log(`${dryRun ? 'would keep' : 'kept'} ${rows} saved inside the managed region below it: ${kept.join(', ')}`)
    }
    for (const id of reconciled?.duplicates ?? []) {
      log(`warning: ${id} is declared both inside and outside the managed region; the copy inside is kept below it as a comment`)
    }
    if (dryRun) {
      if (repairLinks) console.log('  would repair missing local links without pnpm install')
      else if (installNeeded) console.log('  would run pnpm install')
      return
    }

    if (nextPatch !== undefined && nextPatch !== currentPatch) atomicWrite(patchPath, nextPatch)
    if (manifestChanged) atomicWrite(manifestPath, nextText)
    atomicWrite(statePath, stateText(state))
    rmSync(join(profileDirectory, legacyStateFilename), { force: true })
    if (!installNeeded) return
    if (repairLinks) {
      if (!otherDependenciesPresent) {
        throw new Error('Cannot repair local links while other declared dependencies are missing; check the profile before running pnpm install manually.')
      }
      repairMissingLinks(missingLinks)
      assertLinkedDependencies(dependencies, 'link repair')
      log(`restored missing local links without pnpm install: ${missingLinks.map(([name]) => name).join(', ')}`)
    } else await installProfile(dependencies)
    atomicWrite(statePath, stateText({ ...state, installedManifestHash: nextHash }))
  })
}

const syncOwnedBundles = async (): Promise<void> => {
  if (!existsSync(manifestPath)) throw new Error(`Profile ${values.profile} has no package.json at ${manifestPath}.`)
  const ownedBundles = readdirSync(packagesRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(packagesRoot, entry.name, 'cordis.patch.yml')))
    .map(entry => ({ name: `@dshfiles/${entry.name}`, directory: join(packagesRoot, entry.name) }))
    .sort((left, right) => left.name.localeCompare(right.name))
  const selectedNames = values.bundle === undefined ? null : new Set(values.bundle)
  if (selectedNames !== null) {
    const unknown = [...selectedNames].filter(name => !ownedBundles.some(bundle => bundle.name === name))
    if (unknown.length > 0) throw new Error(`Unknown owned bundles: ${unknown.join(', ')}`)
  }
  const selectedBundles =
    selectedNames === null
      ? ownedBundles
      : BundleSuppliers.withSuppliers({
          bundles: ownedBundles.filter(bundle => selectedNames.has(bundle.name)).map(bundle => ({ ...bundle, packageId: bundle.name })),
          manifestPath: bundle => join(bundle.directory, 'package.json'),
          supplier: packageId => {
            const bundle = ownedBundles.find(owned => owned.name === packageId)
            return bundle === undefined ? undefined : { ...bundle, packageId }
          },
        })
  const replaced = (name: string): boolean => (selectedNames === null ? isOwned(name) : selectedBundles.some(bundle => bundle.name === name))

  await withProfileLock(async () => {
    const manifest = normalizedManifest(readJson(profileManifestSchema, manifestPath))
    // dsh-superagent runs in a stock profile it owns (docs/superagent.md); every owned bundle would change its Sessions.
    if (selectedNames === null && manifest.dependencies['dsh-superagent'] !== undefined) {
      throw new Error(
        `Profile ${values.profile} runs dsh-superagent, which keeps a stock DSH profile. Leave it unsynchronized, or add one bundle deliberately with --bundle @dshfiles/<name>.`,
      )
    }
    const dependencies = Object.fromEntries([
      ...Object.entries(manifest.dependencies).filter(([name]) => !replaced(name)),
      ...selectedBundles.map(bundle => [bundle.name, `link:${bundle.directory}`]),
    ])
    const bundles = [...manifest.dsh.profile.bundles.filter(name => !replaced(name)), ...selectedBundles.map(bundle => bundle.name)]
    const next = { ...manifest, dependencies, dsh: { ...manifest.dsh, profile: { ...manifest.dsh.profile, bundles } } }

    log(`profile ${values.profile}: ${selectedBundles.length} owned bundles from the repository at ${repositoryRoot}`)
    for (const name of bundles.filter(name => !manifest.dsh.profile.bundles.includes(name))) console.log(`  + ${name}`)
    for (const name of manifest.dsh.profile.bundles.filter(name => isOwned(name) && !bundles.includes(name))) console.log(`  - ${name}`)
    if (dryRun) return
    atomicWrite(manifestPath, `${JSON.stringify(next, null, 2)}\n`)
    await installProfile(dependencies)
  })
}

/** Linked plugins whose bundle is missing or was built from a workspace source that has since changed. */
const staleLinkedBundles = (): readonly string[] => {
  if (!existsSync(manifestPath)) return []
  const manifest = normalizedManifest(readJson(profileManifestSchema, manifestPath))
  return Object.entries(manifest.dependencies).flatMap(([name, spec]) => {
    if (!isOwned(name) || !spec.startsWith('link:')) return []
    const report = BundleFreshness.inspect({ directory: resolve(profileDirectory, spec.slice('link:'.length)) })
    return report.status === 'stale' || report.status === 'unbuilt' ? [name] : []
  })
}

try {
  await (values.bundle === undefined && existsSync(seedManifestPath) ? syncSeededProfile() : syncOwnedBundles())
  const stale = staleLinkedBundles()
  if (stale.length > 0) {
    console.warn(`profile-sync: warning: ${stale.length} plugin bundles are older than their sources and DSH will load the old code: ${stale.join(', ')}`)
    console.warn(`profile-sync: run \`pnpm build --continue\` in ${repositoryRoot}, then restart DSH.`)
  }
  // Rows outside the managed region (a restated preset, a user's own rows) are never reconciled. Say now when the
  // checkout's core cannot start them, rather than at the next Host start.
  const core = Preflight.checkoutCoreEntry(repositoryRoot)
  if (existsSync(core) && existsSync(manifestPath)) {
    const check = Preflight.run({
      sourceRoot: repositoryRoot,
      dshHome,
      profile: values.profile,
      coreEntry: core,
      nodeBinary: process.execPath,
      coreEntrySource: 'this checkout',
    })
    for (const { check: name, message } of check.problems) console.warn(`profile-sync: warning: [${name}] ${message}`)
    if (!check.ok)
      console.warn(`profile-sync: \`node ${join(repositoryRoot, 'scripts/dsh-preflight.mjs')} --apply\` migrates recorded preset changes while DSH is stopped.`)
  }
} catch (error) {
  console.error(`profile-sync: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
