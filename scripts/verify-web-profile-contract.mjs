import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as Schema from 'effect/Schema'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const profileRoot = join(repositoryRoot, 'profiles/web')
const pluginsRoot = join(repositoryRoot, 'plugins/@dshfiles')
const profileManifestSchema = Schema.Struct({
  dependencies: Schema.Record(Schema.String, Schema.String),
  dsh: Schema.Struct({ profile: Schema.Struct({ bundles: Schema.Array(Schema.String) }) }),
})
const bundleManifestSchema = Schema.Struct({
  name: Schema.String,
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  peerDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  dsh: Schema.optionalKey(
    Schema.Struct({
      bundle: Schema.optionalKey(Schema.Unknown),
      client: Schema.optionalKey(Schema.Struct({ external: Schema.optionalKey(Schema.Array(Schema.String)) })),
    }),
  ),
})

const readJson = async (path, schema) => Schema.decodeUnknownSync(schema)(JSON.parse(await readFile(path, 'utf8')))
const isOwnedPackage = packageId => /^@dshfiles\/[^/]+$/.test(packageId)
const packageIdFromExternal = external => /^@dshfiles\/[^/]+/.exec(external)?.[0]
// Optional personal-project bundles require explicit selection, never activation by source synchronization.
// thread-share serves an unauthenticated read-only route and can start a public tunnel, so it is security-sensitive.
// mermaid-diagrams changes how every ```mermaid fence renders, so a profile owner enables it deliberately.
// conversation-cleanup permanently deletes conversation logs, so it stays out of the shared Web profile (see its README).
// tool-bash and tool-fs replace the stock bash and filesystem tools; measured Sessions showed too little gain to seed
// them (docs/tool-diet.md), so the web seed keeps the stock tools and a profile owner opts into the forks.
// opencode-compat loads third-party OpenCode plugin code into the Host, so a profile owner selects it deliberately.
// component-gallery is a plugin author's reference page; its ~0.5 MB client was parsed on every page load for users
// who never open it, so plugin authors add it to their own profile.
// backlog-gitea needs an explicit remote instance, credential and binding; keep-awake starts an OS sleep inhibitor
// during work by default. Neither belongs to an unconfigured shared profile.
const optInWebBundles = new Set([
  '@dshfiles/tool-search',
  '@dshfiles/resource-packs',
  '@dshfiles/thread-share',
  '@dshfiles/mermaid-diagrams',
  '@dshfiles/conversation-cleanup',
  '@dshfiles/tool-bash',
  '@dshfiles/tool-fs',
  '@dshfiles/opencode-compat',
  '@dshfiles/component-gallery',
  '@dshfiles/backlog-gitea',
  '@dshfiles/keep-awake',
])

/** A seeded profile reconciles only this region, so a stock-row override above it never reaches an existing profile. */
const managedRegion = patch => {
  const start = patch.indexOf('# BEGIN NIX-MANAGED DSH PLUGINS')
  const end = patch.indexOf('# END NIX-MANAGED DSH PLUGINS', start)
  return start === -1 || end === -1 ? '' : patch.slice(start, end)
}
const disablesStockRow = patch => /id:\s*['"]?session-query-sqlite['"]?[\s\S]{0,200}?disabled:\s*true/u.test(patch)

/**
 * One process may own the `sessionQuery` service, and the stock SQLite row registers before every owned bundle. While
 * it stays enabled it wins the service, so content search silently runs on the read path that freezes the Host instead
 * of the owned worker. Both layers are needed: the bundle patch covers a profile whose local layer never mentions the
 * row, and the seed's managed region covers a profile seeded while the row was still enabled locally.
 */
export const sessionSearchOwnershipErrors = ({ seedPatch, bundlePatch, bundles }) => {
  if (!bundles.includes('@dshfiles/session-search')) return []
  const errors = []
  if (!disablesStockRow(managedRegion(seedPatch))) {
    errors.push('profiles/web/cordis.patch.yml must disable session-query-sqlite inside the managed region: an existing profile only reconciles that region.')
  }
  if (!disablesStockRow(bundlePatch)) {
    errors.push('@dshfiles/session-search/cordis.patch.yml must disable session-query-sqlite so its own bundle wins the sessionQuery service.')
  }
  return errors
}

export const webProfileContractErrors = (profile, bundleManifests) => {
  const profileBundles = new Set(profile.dsh.profile.bundles)
  const sourceBundles = new Map(bundleManifests.map(manifest => [manifest.name, manifest]))
  const errors = []

  for (const manifest of bundleManifests) {
    if (manifest.dsh?.bundle === undefined || profileBundles.has(manifest.name) || optInWebBundles.has(manifest.name)) continue
    errors.push(`${manifest.name}: owned DSH bundle is neither included in profiles/web nor marked opt-in.`)
  }

  for (const packageId of profileBundles) {
    if (!isOwnedPackage(packageId)) continue

    const manifest = sourceBundles.get(packageId)
    if (manifest === undefined) {
      errors.push(`${packageId}: profile bundle has no source package manifest.`)
      continue
    }
    if (manifest.dsh === undefined) {
      errors.push(`${packageId}: source package has no DSH bundle metadata.`)
      continue
    }

    if (manifest.name !== packageId) errors.push(`${packageId}: source package declares name ${manifest.name}.`)
    if (profile.dependencies[packageId] === undefined) errors.push(`${packageId}: profile bundle has no dependency entry.`)

    for (const dependency of [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]) {
      const provider = packageIdFromExternal(dependency)
      if (provider === undefined || provider === packageId || sourceBundles.get(provider)?.dsh?.bundle === undefined) continue
      if (profile.dependencies[provider] === undefined) {
        errors.push(`${packageId}: owned plugin dependency ${provider} is missing from profiles/web dependencies.`)
      }
      if (!profileBundles.has(provider)) {
        errors.push(`${packageId}: owned plugin dependency ${provider} is missing from dsh.profile.bundles.`)
      }
    }

    for (const external of manifest.dsh.client?.external ?? []) {
      const provider = packageIdFromExternal(external)
      if (provider === undefined || provider === packageId) continue
      if (profile.dependencies[provider] === undefined) {
        errors.push(`${packageId}: external provider ${provider} is missing from profiles/web dependencies.`)
      }
      if (!profileBundles.has(provider)) {
        errors.push(`${packageId}: external provider ${provider} is missing from dsh.profile.bundles.`)
      }
    }
  }

  for (const manifest of bundleManifests) {
    if (manifest.dsh === undefined || profile.dependencies[manifest.name] === undefined) continue
    if (!profile.dependencies[manifest.name].startsWith('link:')) {
      errors.push(`${manifest.name}: local profile dependency must use a link: source.`)
    }
    if (!profileBundles.has(manifest.name)) errors.push(`${manifest.name}: profile dependency is not registered in dsh.profile.bundles.`)
  }

  return errors
}

const verifyWebProfileContract = async () => {
  const profile = await readJson(join(profileRoot, 'package.json'), profileManifestSchema)
  const sourceEntries = await readdir(pluginsRoot, { withFileTypes: true })
  const bundleManifests = []
  for (const entry of sourceEntries) {
    if (!entry.isDirectory()) continue
    const packagePath = join(pluginsRoot, entry.name, 'package.json')
    try {
      bundleManifests.push(await readJson(packagePath, bundleManifestSchema))
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue
      throw error
    }
  }

  return [
    ...webProfileContractErrors(profile, bundleManifests),
    ...sessionSearchOwnershipErrors({
      seedPatch: await readFile(join(profileRoot, 'cordis.patch.yml'), 'utf8'),
      bundlePatch: await readFile(join(pluginsRoot, 'session-search', 'cordis.patch.yml'), 'utf8'),
      bundles: profile.dsh.profile.bundles,
    }),
  ]
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = await verifyWebProfileContract()
  if (errors.length > 0) {
    console.error('Web profile bundle contract failed:')
    for (const error of errors) console.error(`  - ${error}`)
    process.exitCode = 1
  } else {
    console.log('Web profile bundle inclusion and dependency contracts pass.')
  }
}
