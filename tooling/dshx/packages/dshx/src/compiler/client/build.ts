import * as Schema from 'effect/Schema'
import { readdir, readFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createLogger, type InlineConfig, type Plugin } from 'vite'
import { parse } from 'yaml'
import { DEFAULT_COMPATIBILITY } from '../../compat/index.js'
import type { DshCompatibility } from '../../compat/types.js'
import { DshxError } from '../../diagnostics.js'
import { CompilerKernel } from '../kernel.js'
import type { BuildReport, BuildWatcher, ViteExtensionOptions } from '../types.js'
import { clientCssPlugin } from './css.js'
import { SharedRuntime } from './shared-runtime.js'
import { ClientRuntimeStore, type ClientRuntimeOutcome, type ClientRuntimeSnapshot } from './runtime-store.js'
import { CLIENT_SDK_PROVIDERS, CLIENT_SETUP_SERVICE_CAPABILITIES, ClientCapabilityAnalysis, type ClientAnalysisSession } from './capabilities.js'
import { installedLocaleNamespaces } from './installed.js'
import { LocaleNamespaceOwnershipModel } from './locale-ownership.js'
import { profilePackages } from './profile-scan.js'
import { ClientCompilerGuards } from './guards.js'
import { ClientLazyChunks, type LazyChunkState } from './lazy-chunks.js'
import { clientSlotRegistrations, slotOccupancyConflicts } from './slot-occupancy.js'
import { decodeJson } from '../../json.js'

/** The dependency maps whose names are typo candidates for dsh.client.inject; only the names are read. */
const dependencyMapsSchema = Schema.Struct({
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  peerDependencies: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

/** A Loader row anywhere in cordis.patch.yml; only its id and package name are read. */
const isPatchRow = Schema.is(Schema.Struct({ id: Schema.String, name: Schema.String }))

const VIRTUAL_CLIENT_ENTRY = '\0virtual:dshx-client-entry'
const VIRTUAL_CLIENT_PUBLIC = '\0virtual:dshx-client-public'
const VIRTUAL_CLIENT_API_HOOKS = '\0virtual:dshx-client-api-hooks'
const VIRTUAL_CLIENT_HOST_STORAGE = '\0virtual:dshx-client-host-storage'
const VIRTUAL_CLIENT_SETTINGS_HOOK = '\0virtual:dshx-client-settings-hook'
const DSHX_CLIENT_PUBLIC = '@dshfiles/dshx/client'
const DSHX_API_PUBLIC = '@dshfiles/dshx/api'
const DSHX_SETTINGS_PUBLIC = '@dshfiles/dshx/settings'
const DSHX_CONVERSATION_PUBLIC = '@dshfiles/dshx/experimental/conversation'
const SETTINGS_PROVIDER_PACKAGE = '@deepseek-ai/dsh-client-ui-settings'
const SETTINGS_CAPABILITY_GLOBAL = '__DSHX_CLIENT_SETTINGS_CAPABILITY__'
const API_PROVIDER_PACKAGE = '@deepseek-ai/dsh-client-connection'
const API_CAPABILITY_GLOBAL = '__DSHX_CLIENT_API_CAPABILITY__'
const CONVERSATION_PROVIDER_PACKAGES = ['@deepseek-ai/dsh-client-ui-conversation'] as const
const LOCALE_PROVIDER_PACKAGE = '@deepseek-ai/dsh-client-locale'
const CLIENT_RUNTIME_PATH = fileURLToPath(new URL('../../client/runtime.js', import.meta.url))
const CLIENT_DEFINE_PATH = fileURLToPath(new URL('../../client/define.js', import.meta.url))
const CLIENT_SDK_PATH = fileURLToPath(new URL('../../sdk/client.js', import.meta.url))
const CLIENT_LOCALE_PATH = fileURLToPath(new URL('../../client/locale.js', import.meta.url))
const CLIENT_HOST_COMMANDS_PATH = fileURLToPath(new URL('../../client/host-commands.js', import.meta.url))
const CLIENT_API_PATH = fileURLToPath(new URL('../../api/client.js', import.meta.url))
const CLIENT_BROKER_PATH = fileURLToPath(new URL('../../client/broker.js', import.meta.url))
const CLIENT_APP_SERVICES_PATH = fileURLToPath(new URL('../../client/app-services.js', import.meta.url))
const CLIENT_APP_CONTRACTS_PATH = fileURLToPath(new URL('../../client/app-contracts.js', import.meta.url))
const CLIENT_LINKS_PATH = fileURLToPath(new URL('../../client/links.js', import.meta.url))
const CLIENT_COMMAND_CHORDS_PATH = fileURLToPath(new URL('../../client/command-chords.js', import.meta.url))
const CLIENT_COMMAND_KEYS_PATH = fileURLToPath(new URL('../../client/command-keys.js', import.meta.url))
const CLIENT_REGISTRIES_PATH = fileURLToPath(new URL('../../client/registries.js', import.meta.url))
const CLIENT_STORE_PATH = fileURLToPath(new URL('../../client/store.js', import.meta.url))
const CLIENT_HOOKS_PATH = fileURLToPath(new URL('../../client/hooks.js', import.meta.url))
const CLIENT_PLUGIN_CONTEXT_PATH = fileURLToPath(new URL('../../client/plugin-context.js', import.meta.url))
const API_DEFINE_PATH = fileURLToPath(new URL('../../api/define.js', import.meta.url))
const API_RUNTIME_PATH = fileURLToPath(new URL('../../api/runtime.js', import.meta.url))
const API_CLIENT_EVENTS_PATH = fileURLToPath(new URL('../../api/client-events.js', import.meta.url))
const API_RESOURCE_PATH = fileURLToPath(new URL('../../api/api-resource.js', import.meta.url))
const API_RESOURCE_STORE_PATH = fileURLToPath(new URL('../../api/resource-store.js', import.meta.url))
const CLIENT_HOST_STORAGE_PATH = fileURLToPath(new URL('../../client/host-storage.js', import.meta.url))
const CLIENT_PAGE_READ_PATH = fileURLToPath(new URL('../../client/page-read.js', import.meta.url))
const API_COMMON_PATH = fileURLToPath(new URL('../../api/common.js', import.meta.url))
const API_ZOD_VIEW_PATH = fileURLToPath(new URL('../../api/zod-view.js', import.meta.url))
const SETTINGS_DEFINE_PATH = fileURLToPath(new URL('../../settings/define.js', import.meta.url))
const SETTINGS_CLIENT_PATH = fileURLToPath(new URL('../../settings/client.js', import.meta.url))
const SETTINGS_OBSERVE_PATH = fileURLToPath(new URL('../../settings/observe.js', import.meta.url))
const SETTINGS_PAGE_RENDERER_PATH = fileURLToPath(new URL('../../settings/page-renderer.js', import.meta.url))
const SETTINGS_SECTION_ENTRIES_PATH = fileURLToPath(new URL('../../settings/section-entries.js', import.meta.url))
const SETTINGS_WRITE_JOURNAL_PATH = fileURLToPath(new URL('../../settings/write-journal.js', import.meta.url))
const SETTINGS_SECTION_ENTRIES_SCHEMA_PATH = fileURLToPath(new URL('../../settings/section-entries-schema.js', import.meta.url))
const CONVERSATION_DEFINE_PATH = fileURLToPath(new URL('../../conversation/define.js', import.meta.url))
const RUNTIME_ROOT = fileURLToPath(new URL('../../', import.meta.url))
/** Every runtime module the Client entry and its public virtual modules import; their closure is one snapshot. */
const CLIENT_RUNTIME_ENTRIES = [
  CLIENT_RUNTIME_PATH,
  CLIENT_DEFINE_PATH,
  CLIENT_SDK_PATH,
  CLIENT_LOCALE_PATH,
  CLIENT_HOST_COMMANDS_PATH,
  CLIENT_API_PATH,
  CLIENT_BROKER_PATH,
  CLIENT_APP_SERVICES_PATH,
  CLIENT_APP_CONTRACTS_PATH,
  CLIENT_LINKS_PATH,
  CLIENT_COMMAND_CHORDS_PATH,
  CLIENT_REGISTRIES_PATH,
  CLIENT_STORE_PATH,
  CLIENT_HOOKS_PATH,
  CLIENT_PLUGIN_CONTEXT_PATH,
  API_DEFINE_PATH,
  API_RUNTIME_PATH,
  API_CLIENT_EVENTS_PATH,
  API_RESOURCE_PATH,
  API_RESOURCE_STORE_PATH,
  CLIENT_HOST_STORAGE_PATH,
  CLIENT_PAGE_READ_PATH,
  API_COMMON_PATH,
  API_ZOD_VIEW_PATH,
  SETTINGS_DEFINE_PATH,
  SETTINGS_CLIENT_PATH,
  SETTINGS_OBSERVE_PATH,
  SETTINGS_PAGE_RENDERER_PATH,
  SETTINGS_SECTION_ENTRIES_PATH,
  SETTINGS_WRITE_JOURNAL_PATH,
  SETTINGS_SECTION_ENTRIES_SCHEMA_PATH,
  CONVERSATION_DEFINE_PATH,
]

/** Options for producing one DSH-compatible lazy-CJS client bundle. */
export interface BuildClientOptions {
  readonly packageId: string
  readonly logicalName?: string
  readonly entry: string
  readonly outDir: string
  readonly root?: string
  readonly sourcemap?: boolean
  readonly minify?: boolean
  readonly declarations?: boolean
  readonly vite?: ViteExtensionOptions
  readonly bundleDependencies?: readonly string[]
  readonly external?: readonly string[]
  /** Package id of the shared-runtime supplier whose modules replace private copies. */
  readonly shared?: string
  /** Exact module specifiers this package supplies as a shared runtime. */
  readonly sharedRuntime?: readonly string[]
  /** As a supplier, also serve every stored DSHX Client runtime snapshot by its content-hash key. */
  readonly sharedDshxRuntime?: boolean
  /** `shared` reads the DSHX Client runtime from the `shared` supplier when it serves this runtime's hash. */
  readonly dshxRuntime?: 'inline' | 'shared'
  /** Package edges declared by dsh.client.inject. */
  readonly inject?: readonly string[]
  /**
   * DSH profile whose installed plugin set scopes sibling locale-namespace
   * conflicts. Omitted means shipped namespaces are still refused, but a plugin
   * installed alongside this one cannot be detected.
   */
  readonly localeOwnershipProfile?: string
  readonly compatibility?: DshCompatibility
}

export type ClientBuildResult = BuildReport & { readonly dshxClientRuntime?: ClientRuntimeOutcome }

interface ClientRuntimeChoice {
  readonly outcome: ClientRuntimeOutcome
  readonly snapshot?: ClientRuntimeSnapshot
}

/**
 * Decide once per build whether this consumer reads the DSHX Client runtime from its supplier. Sharing must not change
 * which instance any runtime import loads: every bare import the runtime makes must already reach this plugin through
 * the page or the same supplier, never a private copy, or the shared runtime and the plugin would disagree on it.
 */
async function clientRuntimeChoice(paths: Awaited<ReturnType<typeof resolveOptions>>, options: BuildClientOptions): Promise<ClientRuntimeChoice | undefined> {
  if (options.dshxRuntime !== 'shared') return undefined
  const inline = (reason: string): ClientRuntimeChoice => ({ outcome: { mode: 'inline', reason } })
  if (options.shared === undefined) return inline('client.dshxRuntime "shared" needs a client.shared supplier')
  const prepared = await ClientRuntimeStore.prepare({ runtimeRoot: RUNTIME_ROOT, entries: CLIENT_RUNTIME_ENTRIES })
  if ('reason' in prepared) return inline(prepared.reason)
  const supplier = await SharedRuntime.readSupplier({ root: paths.root, supplier: options.shared, external: options.external ?? [] })
  if ([...prepared.keys.values()].some(key => !supplier.modules.has(key)))
    return inline(`${options.shared} does not serve DSHX client runtime ${prepared.hash}; rebuild it with client.sharedRuntime.dshxRuntime, then this package`)
  const compatibility = options.compatibility ?? DEFAULT_COMPATIBILITY
  const page = new Set([...compatibility.client.platformModules, ...compatibility.client.preloadedExternals, ...(options.external ?? [])])
  const bundled = (specifier: string): boolean =>
    (options.bundleDependencies ?? []).some(dependency => specifier === dependency || specifier.startsWith(`${dependency}/`))
  const unshared = [...prepared.bare].filter(specifier => bundled(specifier) || !(page.has(specifier) || supplier.modules.has(specifier)))
  if (unshared.length > 0) return inline(`the runtime imports ${unshared.join(', ')}, which ${options.shared} does not share with this package`)
  return { outcome: { mode: 'shared', hash: prepared.hash }, snapshot: prepared }
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path !== '' && !path.startsWith('..') && !isAbsolute(path)
}

const PLUGIN_PAGE_SLOT = 'plugins.bundle.config'

/**
 * Loader row ids this package inserts for itself. DSHX requires a Settings
 * namespace to equal its row id, so these are the namespaces the package's
 * Plugins page can render; the runtime shows only the ones the Host serves.
 * A client that registers its own bundle page keeps it.
 */
async function pluginPageNamespaces(root: string, entry: string, packageId: string): Promise<readonly string[]> {
  let patch: unknown
  try {
    patch = parse(await readFile(resolve(root, 'cordis.patch.yml'), 'utf8'))
  } catch {
    return []
  }
  const ids = new Set<string>()
  const readPatchRowIds = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(readPatchRowIds)
      return
    }
    if (typeof value !== 'object' || value === null) return
    if (isPatchRow(value) && (value.name === packageId || value.name.startsWith(`${packageId}/`))) ids.add(value.id)
    Object.values(value).forEach(readPatchRowIds)
  }
  readPatchRowIds(patch)
  if (ids.size === 0) return []
  const registrations = await clientSlotRegistrations(entry, root)
  return registrations.some(registration => registration.slot === PLUGIN_PAGE_SLOT) ? [] : [...ids]
}

function clientEntryPlugin(paths: Awaited<ReturnType<typeof resolveOptions>>, options: BuildClientOptions): Plugin {
  const name = options.logicalName ?? options.packageId
  return {
    name: 'dshx-client-entry',
    enforce: 'pre',
    resolveId(source) {
      if (
        source === VIRTUAL_CLIENT_ENTRY ||
        source === VIRTUAL_CLIENT_API_HOOKS ||
        source === VIRTUAL_CLIENT_HOST_STORAGE ||
        source === VIRTUAL_CLIENT_SETTINGS_HOOK ||
        source === DSHX_CLIENT_PUBLIC ||
        source === DSHX_API_PUBLIC ||
        source === DSHX_SETTINGS_PUBLIC ||
        source === DSHX_CONVERSATION_PUBLIC
      ) {
        if (source === VIRTUAL_CLIENT_API_HOOKS || source === VIRTUAL_CLIENT_HOST_STORAGE || source === VIRTUAL_CLIENT_SETTINGS_HOOK) return source
        if (source === DSHX_CLIENT_PUBLIC) return VIRTUAL_CLIENT_PUBLIC
        if (source === DSHX_API_PUBLIC) return `${VIRTUAL_CLIENT_PUBLIC}-api`
        if (source === DSHX_SETTINGS_PUBLIC) return `${VIRTUAL_CLIENT_PUBLIC}-settings`
        if (source === DSHX_CONVERSATION_PUBLIC) return `${VIRTUAL_CLIENT_PUBLIC}-conversation`
        return VIRTUAL_CLIENT_ENTRY
      }
      return null
    },
    async load(id) {
      if (id === VIRTUAL_CLIENT_PUBLIC)
        return [
          `import { ClientContributionModel } from ${JSON.stringify(CLIENT_DEFINE_PATH)}`,
          'export const defineClient = ClientContributionModel.defineClient',
          'export const defineSlot = ClientContributionModel.defineSlot',
          `export { defineClientPlugin } from ${JSON.stringify(CLIENT_SDK_PATH)}`,
          `import { LocaleNamespaceModel } from ${JSON.stringify(CLIENT_LOCALE_PATH)}`,
          'export const declareLocaleNamespace = LocaleNamespaceModel.declareNamespace',
          'export const defineLocale = LocaleNamespaceModel.define',
          'export const plural = LocaleNamespaceModel.plural',
          `import { HostCommandsModel } from ${JSON.stringify(CLIENT_HOST_COMMANDS_PATH)}`,
          `export { observeStandaloneDisplay } from ${JSON.stringify(CLIENT_HOST_COMMANDS_PATH)}`,
          'export const hasHostCommandRegistry = HostCommandsModel.hasRegistry',
          'export const runHostCommand = HostCommandsModel.run',
          `export { useApi, useApiEvent, useApiQuery, useResource } from ${JSON.stringify(VIRTUAL_CLIENT_API_HOOKS)}`,
          `import { ResourceStoreModel } from ${JSON.stringify(API_RESOURCE_STORE_PATH)}`,
          'export const resourceStore = ResourceStoreModel.page',
          `import { ApiResourceModel } from ${JSON.stringify(API_RESOURCE_PATH)}`,
          'export const apiResource = ApiResourceModel.register',
          'export const invalidateApiResources = ApiResourceModel.invalidate',
          `export { hostStorage } from ${JSON.stringify(VIRTUAL_CLIENT_HOST_STORAGE)}`,
          `import { ApiClientEventsModel } from ${JSON.stringify(API_CLIENT_EVENTS_PATH)}`,
          'export const subscribeApiEvent = ApiClientEventsModel.subscribe',
          `import { PageReadModel } from ${JSON.stringify(CLIENT_PAGE_READ_PATH)}`,
          'export const joinPageRead = PageReadModel.join',
          `import { ApiRuntimeModel } from ${JSON.stringify(API_RUNTIME_PATH)}`,
          'export const createApiClient = ApiRuntimeModel.createClient',
          'export const createRegisteredApiClient = ApiRuntimeModel.createRegisteredClient',
          `export { observeSettings, useSettings } from ${JSON.stringify(VIRTUAL_CLIENT_SETTINGS_HOOK)}`,
          `export { createSettingsClientRuntime } from ${JSON.stringify(SETTINGS_CLIENT_PATH)}`,
          `import { SettingsPageRendererModel } from ${JSON.stringify(SETTINGS_PAGE_RENDERER_PATH)}`,
          'export const provideSettingsPageRenderer = SettingsPageRendererModel.provide',
          `import { BrowserBroker } from ${JSON.stringify(CLIENT_BROKER_PATH)}`,
          'export const defineContract = BrowserBroker.defineContract',
          'export const defineRegistry = BrowserBroker.defineRegistry',
          'export const contributionFailures = BrowserBroker.failures',
          `import { PluginContextModel } from ${JSON.stringify(CLIENT_PLUGIN_CONTEXT_PATH)}`,
          'export const constantSource = PluginContextModel.constant',
          'export const createSource = PluginContextModel.signal',
          `export { Command, Composer, Dialogs, SessionScreen, Toasts } from ${JSON.stringify(CLIENT_APP_SERVICES_PATH)}`,
          `import { AppServicesModel } from ${JSON.stringify(CLIENT_APP_SERVICES_PATH)}`,
          'export const appDialogs = AppServicesModel.dialogs',
          `export { LinkHandler, MarkdownLinks } from ${JSON.stringify(CLIENT_LINKS_PATH)}`,
          `export { Browser, Changes, Files } from ${JSON.stringify(CLIENT_APP_CONTRACTS_PATH)}`,
          `export { ComposerAction, ComposerPill, ComposerTool, ComposerTools, FileViewer, HeaderAction, MenuItem, Overlay, Panel, PluginDetailBadge, PluginDetailSection, SessionRowAccessory, SettingsSection } from ${JSON.stringify(CLIENT_REGISTRIES_PATH)}`,
          `export { CommandChords } from ${JSON.stringify(CLIENT_COMMAND_CHORDS_PATH)}`,
          `export { CommandKeys } from ${JSON.stringify(CLIENT_COMMAND_KEYS_PATH)}`,
          `import { StoreModel } from ${JSON.stringify(CLIENT_STORE_PATH)}`,
          'export const defineStore = StoreModel.define',
          `import { PluginHooksModel } from ${JSON.stringify(CLIENT_HOOKS_PATH)}`,
          'export const usePlugin = PluginHooksModel.usePlugin',
          'export const useSubscribable = PluginHooksModel.useSubscribable',
          'export const useContract = PluginHooksModel.useContract',
          'export const useRegistry = PluginHooksModel.useRegistry',
          'export const useContributionFailures = PluginHooksModel.useContributionFailures',
          'export const useKeyed = PluginHooksModel.useKeyed',
          'export const useLatest = PluginHooksModel.useLatest',
          `import { SettingsSearchEntriesModel } from ${JSON.stringify(SETTINGS_SECTION_ENTRIES_PATH)}`,
          'export const settingsSearchEntries = SettingsSearchEntriesModel.current',
          'export const subscribeSettingsSearchEntries = SettingsSearchEntriesModel.subscribe',
          'export const publishSettingsSearchEntries = SettingsSearchEntriesModel.publish',
          `export { SettingsWriteJournal } from ${JSON.stringify(SETTINGS_WRITE_JOURNAL_PATH)}`,
          '',
        ].join('\n')
      if (id === VIRTUAL_CLIENT_API_HOOKS) {
        return [
          `import { useApi as useApiImplementation, useApiEvent as useApiEventImplementation, useApiQuery as useApiQueryImplementation, useResource as useResourceImplementation } from ${JSON.stringify(CLIENT_API_PATH)}`,
          'export function useApi(...args) { return useApiImplementation(...args) }',
          'export function useResource(...args) { return useResourceImplementation(...args) }',
          'export function useApiEvent(...args) { return useApiEventImplementation(...args) }',
          'export function useApiQuery(...args) { return useApiQueryImplementation(...args) }',
          '',
        ].join('\n')
      }
      // Its own module, not a plugin-context service, so only a bundle that calls it carries the storage client.
      if (id === VIRTUAL_CLIENT_HOST_STORAGE) {
        return [
          `import { HostStorageModel } from ${JSON.stringify(CLIENT_HOST_STORAGE_PATH)}`,
          'export function hostStorage(...args) { return HostStorageModel.forPlugin(...args) }',
          '',
        ].join('\n')
      }
      if (id === VIRTUAL_CLIENT_SETTINGS_HOOK) {
        return [
          `import { useSettings as useSettingsImplementation } from ${JSON.stringify(SETTINGS_CLIENT_PATH)}`,
          `import { observeSettings as observeSettingsImplementation } from ${JSON.stringify(SETTINGS_OBSERVE_PATH)}`,
          'export function useSettings(...args) { return useSettingsImplementation(...args) }',
          'export function observeSettings(...args) { return observeSettingsImplementation(...args) }',
          '',
        ].join('\n')
      }
      if (id === `${VIRTUAL_CLIENT_PUBLIC}-api`) {
        return [
          `import { ApiDefinitionModel } from ${JSON.stringify(API_DEFINE_PATH)}`,
          'export const defineApi = ApiDefinitionModel.define',
          'export const DSHX_REGISTRY_OWNER = ApiDefinitionModel.registryOwner',
          'export const dshxRegistryApi = ApiDefinitionModel.registryApi',
          'export const method = ApiDefinitionModel.method',
          'export const event = ApiDefinitionModel.event',
          `export { isApiError, isApiOwnerMissing, PluginApiError } from ${JSON.stringify(API_COMMON_PATH)}`,
          `export { zodSchemaFromEffect } from ${JSON.stringify(API_ZOD_VIEW_PATH)}`,
          '',
        ].join('\n')
      }
      if (id === `${VIRTUAL_CLIENT_PUBLIC}-settings`) {
        return [
          `import { SettingsDefinitionModel } from ${JSON.stringify(SETTINGS_DEFINE_PATH)}`,
          'export const defineSettings = SettingsDefinitionModel.define',
          `export { settingsSearchEntriesSchema, settingsSearchEntryFields, settingsSearchEntrySchema, settingsSectionMetadataSchema } from ${JSON.stringify(SETTINGS_SECTION_ENTRIES_SCHEMA_PATH)}`,
          '',
        ].join('\n')
      }
      if (id === `${VIRTUAL_CLIENT_PUBLIC}-conversation`) {
        return [
          `import { ConversationContributionModel } from ${JSON.stringify(CONVERSATION_DEFINE_PATH)}`,
          'export const defineConversation = ConversationContributionModel.define',
          '',
        ].join('\n')
      }
      if (id !== VIRTUAL_CLIENT_ENTRY) return null
      const metadata = {
        packageId: options.packageId,
        logicalName: name,
        sourceFile: relative(paths.root, paths.entry).replaceAll('\\', '/'),
        compatibility: options.compatibility ?? DEFAULT_COMPATIBILITY,
        pluginPageNamespaces: await pluginPageNamespaces(paths.root, paths.entry, options.packageId),
      }
      return [
        `import * as source from ${JSON.stringify(paths.entry)}`,
        `import { createClientModule } from ${JSON.stringify(CLIENT_RUNTIME_PATH)}`,
        `const settingsCapability = globalThis[${JSON.stringify(SETTINGS_CAPABILITY_GLOBAL)}] === true`,
        `const apiCapability = globalThis[${JSON.stringify(API_CAPABILITY_GLOBAL)}] === true`,
        `const plugin = createClientModule(source, { ...${JSON.stringify(metadata)}, settingsCapability, apiCapability })`,
        'export const name = plugin.name',
        'export const inject = plugin.inject',
        'export const Config = plugin.Config',
        // An arrow: Cordis constructs an `apply` with a prototype and drops its returned disposer.
        'export const apply = (ctx, config) => plugin.apply(ctx, config)',
        ...(options.sharedRuntime === undefined ? [] : [SharedRuntime.supplierEntryExport()]),
        ...(options.shared === undefined ? [] : [SharedRuntime.consumerEntryImport(options.shared)]),
        '',
      ].join('\n')
    },
  }
}

/**
 * Module membership survives tree-shaking: the public Client module re-exports both hook modules, so a plugin that
 * imports only `defineClient` still lands them in the chunk. Read the exports the bundler actually kept instead.
 */
function retainedHookExports(modules: Record<string, { readonly renderedExports: readonly string[] } | undefined>, virtualId: string): readonly string[] {
  return modules[virtualId]?.renderedExports ?? []
}

/** Infer optional Client capabilities only from code retained in the final chunk. */
function clientCapabilitiesPlugin(options: BuildClientOptions): Plugin {
  return {
    name: 'dshx-client-capabilities',
    enforce: 'post',
    generateBundle(_output, bundle) {
      const chunk = Object.values(bundle).find(item => item.type === 'chunk' && item.isEntry)
      if (chunk === undefined || chunk.type !== 'chunk') return
      const settingsRetained = retainedHookExports(chunk.modules, VIRTUAL_CLIENT_SETTINGS_HOOK).length > 0
      const apiRetained = [VIRTUAL_CLIENT_API_HOOKS, VIRTUAL_CLIENT_HOST_STORAGE].some(module => retainedHookExports(chunk.modules, module).length > 0)
      if (settingsRetained && !(options.inject ?? []).includes(SETTINGS_PROVIDER_PACKAGE)) {
        throw new DshxError('DSHX1203', 'useSettings()/observeSettings() requires the official Settings Scope provider package edge.', {
          hint: `Add ${JSON.stringify(SETTINGS_PROVIDER_PACKAGE)} to package.json dsh.client.inject, then rebuild.`,
        })
      }
      if (apiRetained && !(options.inject ?? []).includes(API_PROVIDER_PACKAGE)) {
        throw new DshxError('DSHX1203', 'useApi()/useApiQuery()/hostStorage() requires the official Client Connection provider package edge.', {
          hint: `Add ${JSON.stringify(API_PROVIDER_PACKAGE)} to package.json dsh.client.inject, then rebuild.`,
        })
      }
      // Matches both `globalThis["X"] === true` and the minified `globalThis.X===!0`.
      const capabilityExpression = (name: string): RegExp => new RegExp(`globalThis(?:\\[["'\`]${name}["'\`]\\]|\\.${name})\\s*===\\s*(?:true|!0)`, 'g')
      const settingsExpression = capabilityExpression(SETTINGS_CAPABILITY_GLOBAL)
      const apiExpression = capabilityExpression(API_CAPABILITY_GLOBAL)
      chunk.code = chunk.code.replace(settingsExpression, settingsRetained ? 'true' : 'false').replace(apiExpression, apiRetained ? 'true' : 'false')
    },
  }
}

async function validateConversationProviderEdges(
  paths: Awaited<ReturnType<typeof resolveOptions>>,
  options: BuildClientOptions,
  session: ClientAnalysisSession,
): Promise<void> {
  if (!(await ClientCapabilityAnalysis.usesConversationComponents(paths.entry, paths.root, session))) return
  const missing = CONVERSATION_PROVIDER_PACKAGES.filter(packageName => !(options.inject ?? []).includes(packageName))
  if (missing.length === 0) return
  throw new DshxError('DSHX1203', 'Conversation components require the official Conversation UI package edge.', {
    file: paths.entry,
    hint: `Add ${missing.map(packageName => JSON.stringify(packageName)).join(' and ')} to package.json dsh.client.inject, then rebuild.`,
  })
}

async function validateLocaleProviderEdge(
  paths: Awaited<ReturnType<typeof resolveOptions>>,
  options: BuildClientOptions,
  session: ClientAnalysisSession,
): Promise<void> {
  if (!(await ClientCapabilityAnalysis.usesLocales(paths.entry, paths.root, session)) || (options.inject ?? []).includes(LOCALE_PROVIDER_PACKAGE)) return
  throw new DshxError('DSHX1203', 'defineLocale() contributions require the official Locale provider package edge.', {
    file: paths.entry,
    hint: `Add ${JSON.stringify(LOCALE_PROVIDER_PACKAGE)} to package.json dsh.client.inject, then rebuild.`,
  })
}

const MAX_INJECT_TYPO_DISTANCE = 2

const editDistance = (left: string, right: string): number => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row]
    for (let column = 1; column <= right.length; column += 1) {
      const substitution = previous[column - 1]! + (left[row - 1] === right[column - 1] ? 0 : 1)
      current.push(Math.min(previous[column]! + 1, current[column - 1]! + 1, substitution))
    }
    previous = current
  }
  return previous[right.length]!
}

/**
 * `dsh.client.inject` lists package names the Loader must load before this
 * Client. A misspelled name never fails on its own: DSH waits for a provider
 * that does not exist and the plugin silently never activates. Names stay
 * open strings, because DSH resolves edges from its own installation and any
 * browser package is a valid edge, so only a name that is not installed here
 * yet sits one typo away from one that is gets refused.
 */
async function validateInjectPackages(paths: Awaited<ReturnType<typeof resolveOptions>>, options: BuildClientOptions): Promise<void> {
  const inject = options.inject ?? []
  if (inject.length === 0) return
  const resolver = createRequire(resolve(paths.root, 'package.json'))
  const installed = (name: string): boolean =>
    [`${name}/package.json`, name].some(request => {
      try {
        resolver.resolve(request)
        return true
      } catch {
        return false
      }
    })
  const missing = inject.filter(name => !installed(name))
  if (missing.length === 0) return
  const manifest = decodeJson(dependencyMapsSchema, await readFile(resolve(paths.root, 'package.json'), 'utf8').catch(() => '{}'))
  const scoped = await readdir(resolve(paths.root, 'node_modules/@deepseek-ai')).catch((): string[] => [])
  const candidates = [
    ...new Set([
      ...Object.keys(manifest.peerDependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
      ...Object.keys(manifest.dependencies ?? {}),
      ...scoped.map(name => `@deepseek-ai/${name}`),
    ]),
  ].filter(installed)
  for (const name of missing) {
    const suggestion = candidates
      .map(candidate => ({ candidate, distance: editDistance(name, candidate) }))
      .filter(item => item.distance > 0 && item.distance <= MAX_INJECT_TYPO_DISTANCE)
      .sort((left, right) => left.distance - right.distance)[0]?.candidate
    if (suggestion === undefined) continue
    throw new DshxError('DSHX1207', `dsh.client.inject names ${JSON.stringify(name)}, which is not installed; did you mean ${JSON.stringify(suggestion)}?`, {
      file: resolve(paths.root, 'package.json'),
      hint: `Replace it with ${JSON.stringify(suggestion)} in package.json dsh.client.inject. DSH waits for every edge, so a misspelled one keeps the plugin from activating.`,
    })
  }
}

/**
 * A `list` slot addresses entries by `id`, so a plugin that reuses a shipped id
 * lands in the same cell. The cell then renders one occupant and drops the other
 * without any error, which presents as a plugin affordance that is simply never
 * shown. Catching it here turns an invisible runtime absence into a build error.
 */
async function validateSlotOccupancy(paths: Awaited<ReturnType<typeof resolveOptions>>): Promise<void> {
  const conflicts = slotOccupancyConflicts(await clientSlotRegistrations(paths.entry, paths.root))
  const first = conflicts[0]
  if (first === undefined) return
  const identity = first.id === undefined ? (first.key === undefined ? undefined : `key ${JSON.stringify(first.key)}`) : `id ${JSON.stringify(first.id)}`
  throw new DshxError(
    'DSHX1206',
    `Client registers ${JSON.stringify(first.slot)}${identity === undefined ? '' : ` with ${identity}`} and collides with shipped occupant ${JSON.stringify(first.occupant)} at line ${String(first.line)}.`,
    {
      file: first.file,
      hint:
        identity === undefined
          ? 'This single Slot replaces the shipped shell. Register into one of its declared inner Slots, or declare a `priority` only when you intend to replace the shell.'
          : 'Use a distinct id or key to render beside the shipped occupant, or declare a `priority` only when you intend to replace it.',
    },
  )
}

async function validateSetupServiceEdges(
  paths: Awaited<ReturnType<typeof resolveOptions>>,
  options: BuildClientOptions,
  session: ClientAnalysisSession,
): Promise<void> {
  const analysis = await ClientCapabilityAnalysis.setupServices(paths.entry, paths.root, session)
  for (const capability of analysis.sdk?.uses ?? []) {
    if (!Object.hasOwn(CLIENT_SDK_PROVIDERS, capability))
      throw new DshxError('DSHX1205', `Unknown Client SDK capability ${JSON.stringify(capability)}.`, {
        file: analysis.sourceFile ?? paths.entry,
        hint: `Choose one of ${Object.keys(CLIENT_SDK_PROVIDERS).join(', ')} in uses.`,
      })
    const missing = CLIENT_SDK_PROVIDERS[capability]!.filter(provider => !(options.inject ?? []).includes(provider))
    if (missing.length)
      throw new DshxError('DSHX1205', `Client capability ${JSON.stringify(capability)} is missing native provider metadata: ${missing.join(', ')}.`, {
        file: paths.entry,
        hint: 'Run "dshx check --fix" to derive the provider metadata from uses, then rebuild.',
      })
  }
  for (const service of analysis.services) {
    if (
      analysis.inject !== undefined &&
      !analysis.inject.includes(service) &&
      !analysis.autoInject.includes(service) &&
      !analysis.runtimeInject.includes(service)
    ) {
      throw new DshxError('DSHX1204', `defineClient().setup uses ctx.${service}, but defineClient.inject does not declare ${JSON.stringify(service)}.`, {
        file: analysis.sourceFile ?? paths.entry,
        hint: `Add inject: [${JSON.stringify(service)}] to defineClient({...}). dsh.client.inject loads provider packages; it does not inject runtime Cordis services.`,
      })
    }
    const descriptor = CLIENT_SETUP_SERVICE_CAPABILITIES[service]
    const provider = descriptor.packageName
    if (descriptor.availability === 'optional' && !(options.inject ?? []).includes(provider) && !analysis.autoInject.includes(service)) {
      throw new DshxError('DSHX1203', `ctx.${service} requires the official ${service} provider package edge.`, {
        file: analysis.sourceFile ?? paths.entry,
        hint: `Add ${JSON.stringify(provider)} to package.json dsh.client.inject, then rebuild.`,
      })
    }
  }
}

/**
 * Locale namespaces are a client-wide singleton, so a claim has to be checked
 * against every other package that can load alongside this one. Shipped
 * namespaces are always reserved; a sibling plugin only conflicts when a profile
 * installs both, which is why the sibling scan is profile-scoped and silent when
 * the profile cannot be resolved.
 */
async function validateLocaleNamespaceOwnership(
  paths: Awaited<ReturnType<typeof resolveOptions>>,
  options: BuildClientOptions,
  siblings: ReadonlyMap<string, readonly string[]>,
  session: ClientAnalysisSession,
): Promise<void> {
  const claimed = await ClientCapabilityAnalysis.localeNamespaces(paths.entry, paths.root, session)
  if (claimed === undefined || claimed.length === 0) return
  const ownership = LocaleNamespaceOwnershipModel.build(options.packageId)
  for (const [packageId, namespaces] of siblings) LocaleNamespaceOwnershipModel.claim(ownership, packageId, namespaces)
  const conflict = LocaleNamespaceOwnershipModel.findConflict(ownership, claimed)
  if (conflict === undefined) return
  throw new DshxError('DSHX2403', `Locale namespace ${JSON.stringify(conflict.namespace)} is already registered by ${conflict.owner}.`, {
    file: paths.entry,
    hint: conflict.reserved
      ? `${conflict.owner} is a shipped package and always registers this namespace. Declare a namespace you own, such as ${JSON.stringify(`${conflict.namespace}.yourPlugin`)}.`
      : `Profile ${JSON.stringify(options.localeOwnershipProfile)} installs ${conflict.owner} alongside this package. Declare a namespace you own, such as ${JSON.stringify(`${conflict.namespace}.yourPlugin`)}.`,
  })
}

/** Locally installed client plugins that claim a namespace, keyed by package id. */
async function siblingLocaleNamespaces(options: BuildClientOptions): Promise<ReadonlyMap<string, readonly string[]>> {
  const siblings = new Map<string, readonly string[]>()
  if (options.localeOwnershipProfile === undefined) return siblings
  for (const packageId of (await profilePackages(options.localeOwnershipProfile)) ?? []) {
    if (packageId === options.packageId) continue
    const namespaces = await installedLocaleNamespaces(packageId)
    if (namespaces !== undefined && namespaces.length > 0) siblings.set(packageId, namespaces)
  }
  return siblings
}

function clientSetupServiceGuardPlugin(paths: Awaited<ReturnType<typeof resolveOptions>>, options: BuildClientOptions): Plugin {
  return {
    name: 'dshx-client-setup-service-guard',
    async buildStart() {
      // Every watch rebuild is a new generation: it reads the edited sources again.
      const session = ClientCapabilityAnalysis.session()
      await validateSetupServiceEdges(paths, options, session)
      await validateLocaleProviderEdge(paths, options, session)
      await validateLocaleNamespaceOwnership(paths, options, await siblingLocaleNamespaces(options), session)
    },
  }
}

async function resolveOptions(options: BuildClientOptions) {
  if (options.packageId.trim() === '') {
    throw new DshxError('DSHX1001', 'Client package id must not be empty.')
  }
  if (options.logicalName !== undefined && options.logicalName.trim() === '') {
    throw new DshxError('DSHX1001', 'Logical Client name must not be empty.')
  }
  const root = await realpath(resolve(options.root ?? process.cwd()))
  const unresolvedEntry = resolve(root, options.entry)
  const outDir = resolve(root, options.outDir)
  const entry = await realpath(unresolvedEntry).catch((cause: unknown) => {
    throw new DshxError('DSHX1002', `Client entry does not exist: ${unresolvedEntry}`, { cause, file: unresolvedEntry })
  })
  if (outDir === root || isInside(outDir, entry)) {
    throw new DshxError('DSHX1003', `Client output directory ${outDir} would overwrite project sources.`, {
      hint: 'Choose a dedicated output directory such as dist.',
    })
  }
  return { root, entry, outDir }
}

/** A standalone build of one import() target, emitted as a self-contained lazy chunk of the entry. */
interface LazyChunkTarget {
  readonly input: string
  readonly fileName: string
  /** Filled with the chunk's own import() targets, which load as sibling chunks. */
  readonly nested: Map<string, string>
}

async function clientConfig(
  paths: Awaited<ReturnType<typeof resolveOptions>>,
  options: BuildClientOptions,
  watch: boolean,
  lazyState: LazyChunkState,
  runtime: ClientRuntimeChoice | undefined,
  lazy?: LazyChunkTarget,
): Promise<InlineConfig> {
  const compatibility = options.compatibility ?? DEFAULT_COMPATIBILITY
  const externals = new Set([...compatibility.client.platformModules, ...compatibility.client.preloadedExternals, ...(options.external ?? [])])
  const bundleDependencies = options.bundleDependencies ?? []
  const protectedModules = [...compatibility.client.platformModules, ...compatibility.client.preloadedExternals]
  if (bundleDependencies.some(dependency => protectedModules.some(source => source === dependency || source.startsWith(`${dependency}/`)))) {
    throw new DshxError('DSHX4004', 'Client bundleDependencies cannot replace platform module identities.')
  }
  const isBundled = (source: string): boolean => bundleDependencies.some(dependency => source === dependency || source.startsWith(`${dependency}/`))
  const external = (source: string): boolean => externals.has(source) && !isBundled(source)
  const supplier =
    options.shared === undefined
      ? undefined
      : await SharedRuntime.readSupplier({ root: paths.root, supplier: options.shared, external: options.external ?? [] })
  const provided = new Map<string, string>()
  const provide = (specifiers: Iterable<string>, reason: (specifier: string) => string): void => {
    for (const specifier of specifiers) if (!provided.has(specifier)) provided.set(specifier, reason(specifier))
  }
  provide(protectedModules, specifier => `DSH loads ${JSON.stringify(specifier)} for every Client`)
  // DSH serves its own packages whole. An owned package can publish dshx modules next to its Client, and every
  // consumer bundles those contracts on purpose; its exact specifier always stays external anyway.
  const dshPackages = (specifiers: readonly string[] = []): readonly string[] => specifiers.filter(specifier => specifier.startsWith('@deepseek-ai/'))
  provide(dshPackages(options.inject), specifier => `the Host loads ${JSON.stringify(specifier)} first through dsh.client.inject`)
  provide(dshPackages(options.external), specifier => `the Host serves ${JSON.stringify(specifier)} through dsh.client.external`)
  // Runtime snapshot keys name DSHX modules a consumer reaches only through facades; DSHX itself stays bundleable.
  const suppliedPackages = [...(supplier?.modules.keys() ?? [])].filter(specifier => !ClientRuntimeStore.isKey(specifier))
  provide(suppliedPackages, specifier => `shared runtime ${JSON.stringify(options.shared)} provides ${JSON.stringify(specifier)}`)
  let sheetHash: string | undefined
  const assetsInlineLimit = (): boolean => true
  const input = lazy?.input ?? VIRTUAL_CLIENT_ENTRY
  const output = {
    format: 'cjs',
    entryFileNames: lazy?.fileName ?? 'client.js',
    codeSplitting: false,
    exports: 'named',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(options.packageId)},${lazy === undefined ? '' : ` chunk: ${JSON.stringify(lazy.fileName)},`} factory: (require) => {`,
    intro: 'var module = { exports: {} }; var exports = module.exports;',
    footer: 'return module.exports; } });',
  } as const
  const userPlugins = await CompilerKernel.resolveUserPlugins(options.vite?.plugins, watch)
  const mode = watch ? 'development' : 'production'
  const sourcemap = options.sourcemap ?? true
  const boundary = CompilerKernel.boundaryPlugin({
    face: 'client',
    root: paths.root,
    input,
    target: 'es2024',
    assetsInlineLimit,
    external,
    output,
    cssCodeSplit: false,
  })
  /** Workspace source files the shared runtime provides (file → specifier), filled by its consumer plugin at build start. */
  const providedFiles = new Map<string, string>()
  const providedModuleGuard = ClientCompilerGuards.providedModuleGuardPlugin({
    root: paths.root,
    packageId: options.packageId,
    provided,
    bundleDependencies,
    providedFiles,
  })
  const consumer =
    supplier === undefined || options.shared === undefined
      ? []
      : [
          ...(runtime?.snapshot === undefined
            ? []
            : [ClientRuntimeStore.consumerPlugin({ snapshot: runtime.snapshot, runtimeRoot: RUNTIME_ROOT, facade: SharedRuntime.facadeId })]),
          SharedRuntime.consumerPlugin({ supplier: options.shared, modules: supplier.modules, bundleDependencies, root: paths.root, byFile: providedFiles }),
        ]
  const dshxRuntimeStore = options.sharedRuntime !== undefined && options.sharedDshxRuntime === true ? await realpath(resolve(RUNTIME_ROOT, '..')) : undefined
  // A lazy chunk keeps only module transforms and guards: the entry owns CSS, capabilities, declarations and manifests.
  // Modules the entry also bundles resolve to facades over the entry's shared table (ClientLazyChunks.chunkPlugin).
  const plugins =
    lazy === undefined
      ? [
          clientEntryPlugin(paths, options),
          ...(watch ? [clientSetupServiceGuardPlugin(paths, options)] : []),
          ClientCompilerGuards.clientGuardPlugin(externals, options.packageId, bundleDependencies),
          ...userPlugins,
          CompilerKernel.artifactDeclarationPlugin('client', paths.outDir, options.declarations ?? true),
          ...(options.sharedRuntime === undefined
            ? [
                ClientLazyChunks.plugin({
                  root: paths.root,
                  state: lazyState,
                  sourcemap: sourcemap !== false,
                  watch,
                  entryId: VIRTUAL_CLIENT_ENTRY,
                  buildChunk: async (chunkInput, fileName) => {
                    const nested = new Map<string, string>()
                    const config = await clientConfig(paths, options, watch, lazyState, runtime, { input: chunkInput, fileName, nested })
                    const result = await build({ ...config, build: { ...config.build, write: false, watch: null } })
                    const completed = Array.isArray(result) ? result[0] : result
                    if (completed === undefined || !('output' in completed)) throw new DshxError('DSHX1103', `Lazy chunk ${fileName} produced no output.`)
                    return ClientLazyChunks.chunkBuild(completed.output, fileName, nested)
                  },
                }),
              ]
            : []),
          CompilerKernel.dependencyManifestPlugin({
            face: 'client',
            root: paths.root,
            outDir: paths.outDir,
            entryFile: 'client.js',
            extraModules: () => lazyState.extraModules,
          }),
          ...consumer,
          ...(options.sharedRuntime === undefined
            ? []
            : [
                SharedRuntime.supplierPlugin({
                  packageId: options.packageId,
                  root: paths.root,
                  provide: options.sharedRuntime,
                  outDir: paths.outDir,
                  cssHash: () => sheetHash,
                  ...(dshxRuntimeStore !== undefined && {
                    // Publish this DSHX's snapshot first, so a supplier built before its consumers already serves it.
                    keyedModules: async () => {
                      const current = await ClientRuntimeStore.prepare({ runtimeRoot: RUNTIME_ROOT, entries: CLIENT_RUNTIME_ENTRIES })
                      const snapshots = await ClientRuntimeStore.served({
                        packageRoot: dshxRuntimeStore,
                        supplierRoot: paths.root,
                        current: 'hash' in current ? current.hash : undefined,
                      })
                      return snapshots.flatMap(snapshot => snapshot.modules)
                    },
                  }),
                }),
                ...(dshxRuntimeStore === undefined ? [] : [ClientRuntimeStore.supplierPlugin({ root: paths.root, packageRoot: dshxRuntimeStore })]),
              ]),
          clientCssPlugin({
            packageId: options.packageId,
            outDir: paths.outDir,
            suppliedHash: supplier?.cssHash,
            onSheet: hash => {
              sheetHash = hash
            },
          }),
          clientCapabilitiesPlugin(options),
          providedModuleGuard,
          boundary,
          ClientCompilerGuards.singleClientChunkPlugin(lazyState.emitted),
        ]
      : [
          // First, so it also sees the specifiers the entry plugin resolves to virtual modules (@dshfiles/dshx/client).
          ClientLazyChunks.chunkPlugin({ root: paths.root, state: lazyState, packageId: options.packageId, nested: lazy.nested }),
          clientEntryPlugin(paths, options),
          ClientCompilerGuards.clientGuardPlugin(externals, options.packageId, bundleDependencies),
          ...userPlugins,
          ...consumer,
          providedModuleGuard,
          boundary,
        ]
  return {
    root: paths.root,
    configFile: false,
    publicDir: false,
    appType: 'custom',
    mode,
    logLevel: 'error',
    plugins,
    define: {
      'process.env.NODE_ENV': JSON.stringify(mode),
      'import.meta.env.MODE': JSON.stringify(mode),
      'import.meta.env': JSON.stringify({ MODE: mode }),
    },
    oxc: {
      jsx: {
        runtime: 'automatic',
        development: false,
      },
    },
    build: {
      target: 'es2024',
      outDir: paths.outDir,
      emptyOutDir: false,
      copyPublicDir: false,
      cssCodeSplit: false,
      assetsInlineLimit,
      minify: !watch && options.minify === true,
      sourcemap,
      watch: null,
      rollupOptions: {
        input,
        preserveEntrySignatures: 'strict',
        external,
        output,
      },
    },
  }
}

/** Start a Client watcher without awaiting a successful initial build. */
export async function watchClient(options: BuildClientOptions): Promise<BuildWatcher> {
  const paths = await resolveOptions(options)
  await validateSlotOccupancy(paths)
  await validateInjectPackages(paths, options)
  const session = ClientCapabilityAnalysis.session()
  await validateSetupServiceEdges(paths, options, session)
  await validateLocaleProviderEdge(paths, options, session)
  await validateConversationProviderEdges(paths, options, session)
  await validateLocaleNamespaceOwnership(paths, options, await siblingLocaleNamespaces(options), session)
  const config = await clientConfig(paths, options, true, ClientLazyChunks.state(), await clientRuntimeChoice(paths, options))
  return CompilerKernel.buildWatcher(
    await build({
      ...config,
      build: { ...config.build, watch: {} },
    }),
    'client',
    'DSHX1104',
  )
}

/** Build a DSH-compatible client factory with Vite/Rolldown. */
export async function buildClient(options: BuildClientOptions): Promise<ClientBuildResult> {
  const paths = await resolveOptions(options)
  await validateSlotOccupancy(paths)
  await validateInjectPackages(paths, options)
  const session = ClientCapabilityAnalysis.session()
  await validateSetupServiceEdges(paths, options, session)
  await validateLocaleProviderEdge(paths, options, session)
  await validateConversationProviderEdges(paths, options, session)
  await validateLocaleNamespaceOwnership(paths, options, await siblingLocaleNamespaces(options), session)
  const declarations = options.declarations ?? true
  const lazyState = ClientLazyChunks.state()
  const runtime = await clientRuntimeChoice(paths, options)
  for (;;) {
    const config = await clientConfig(paths, options, false, lazyState, runtime)
    const logger = createLogger('error')
    const reportError = logger.error.bind(logger)
    logger.error = (message, errorOptions) => {
      if (!lazyState.retrying) reportError(message, errorOptions)
    }
    try {
      const report = CompilerKernel.buildReport(await build({ ...config, customLogger: logger }), 'client', 'client.js', paths.outDir, declarations, 'DSHX1103')
      return runtime === undefined ? report : { ...report, dshxClientRuntime: runtime.outcome }
    } catch (error) {
      // Each retry inlines at least one more target, so the loop ends once no import() target shares the entry.
      if (lazyState.retrying) continue
      return CompilerKernel.surfaceGuardError(error)
    }
  }
}
