import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import vm from 'node:vm'
import * as Schema from 'effect/Schema'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Plugin } from 'vite'
import { buildClient, watchClient } from '../src/compiler/client/build.js'
import { decodeJson } from '../src/json.js'
import { writePluginFixture } from './plugin-fixture.js'

const temporaryDirectories: string[] = []

/** A function read from a bundle; a test that reads its result decodes it there. */
const FunctionSchema = Schema.declare((value): value is (...arguments_: ReadonlyArray<unknown>) => void => typeof value === 'function')
/** A bundled module's exports, as its compiler-emitted factory returns them; tests decode what they read from it. */
type ModuleExports = object
/** The `require` the Module Loader hands a factory. */
type ModuleRequire = (id: string) => ModuleExports | undefined
/** The compiler-emitted `(require) => module.exports` wrapper a bundle registers. */
type ModuleFactory = (requireModule: ModuleRequire) => ModuleExports
const ModuleFactorySchema = Schema.declare((value): value is ModuleFactory => Schema.is(FunctionSchema)(value))
const clientPluginShape = Schema.Struct({
  name: Schema.String,
  inject: Schema.Array(Schema.String),
  Config: Schema.optionalKey(Schema.Unknown),
  apply: FunctionSchema,
})
const clientRegistrationShape = Schema.Struct({ factory: ModuleFactorySchema })
const identifiedRegistrationShape = Schema.Struct({ id: Schema.String, factory: ModuleFactorySchema })
type ClientPlugin = Schema.Schema.Type<typeof clientPluginShape>

/** A `<style>` element the bundle's CSS injection writes. */
interface FakeStyle {
  dataset: Record<string, string>
  textContent: string
}

/** The slice of `document` a Client bundle's CSS injection uses. */
interface FakeStyleDocument {
  querySelector(selector: string): FakeStyle | null
  createElement(tag: string): FakeStyle
  readonly head: { appendChild(style: FakeStyle): void }
}

/** Run a Client bundle and capture what it hands the Module Loader. */
function captureRegistration(code: string, globals: { readonly document?: FakeStyleDocument } = {}) {
  let registration: unknown
  vm.runInNewContext(code, {
    ...globals,
    window: {
      __ModuleLoader__: {
        load: <Registration>(value: Registration) => {
          registration = value
        },
      },
    },
  })
  return registration
}

function evaluateClientRegistration(code: string) {
  return Schema.decodeUnknownSync(clientRegistrationShape)(captureRegistration(code))
}
const isClientPlugin = (value: unknown): value is ClientPlugin => Schema.decodeUnknownOption(clientPluginShape)(value)._tag === 'Some'

interface ApplyContext {
  received?: unknown
}

async function temporaryProject(): Promise<string> {
  const directory = await mkdtemp(resolve(tmpdir(), 'dshx-fixture-'))
  temporaryDirectories.push(directory)
  await writePluginFixture(directory)
  const clientEntry = resolve(directory, 'src/client.tsx')
  await writeFile(clientEntry, (await readFile(clientEntry, 'utf8')).replaceAll('useQuery', 'useApiQuery'))
  return directory
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})
describe('client compiler', () => {
  it('embeds an explicit owned Client dependency while preserving platform identities', async () => {
    const root = await temporaryProject()
    const dependencyRoot = resolve(root, 'node_modules/@deepseek-ai/dsh-owned-client')
    await mkdir(dependencyRoot, { recursive: true })
    await writeFile(resolve(dependencyRoot, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-owned-client', type: 'module', exports: './index.js' }))
    await writeFile(resolve(dependencyRoot, 'index.js'), 'export const ownedValue = "owned-client-value"')
    await writeFile(
      resolve(root, 'src/client.tsx'),
      "import { defineClient } from '@dshfiles/dshx/client'; import { ownedValue } from '@deepseek-ai/dsh-owned-client'; export default defineClient({ setup() { globalThis.console.log(ownedValue) } })",
    )
    const options = { packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' }
    await expect(buildClient(options)).rejects.toThrow('DSHX1202')
    await buildClient({ ...options, bundleDependencies: ['@deepseek-ai/dsh-owned-client'] })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).toContain('owned-client-value')
    expect(code).not.toContain('require("@deepseek-ai/dsh-owned-client")')
    await expect(buildClient({ ...options, bundleDependencies: ['@deepseek-ai/cordis'] })).rejects.toMatchObject({ code: 'DSHX4004' })
  })

  it('writes a compact dependency manifest next to the client bundle', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/helper.ts'), 'export const helper = "manifest-helper"\n')
    await writeFile(resolve(root, 'src/client.tsx'), "import { helper } from './helper'\nexport const name = helper\nexport function apply() {}\n")
    await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })
    const manifest = decodeJson(
      Schema.Struct({ version: Schema.Number, face: Schema.String, sources: Schema.Array(Schema.String) }),
      await readFile(resolve(root, 'dist/client.js.deps.json'), 'utf8'),
    )
    expect(manifest.version).toBe(1)
    expect(manifest.face).toBe('client')
    expect(manifest.sources).toContain('src/client.tsx')
    expect(manifest.sources).toContain('src/helper.ts')
    expect(manifest.sources).not.toContain('')
  })

  it('emits one lazy-CJS bundle with external React, owned CSS, and a TSX sourcemap', async () => {
    const root = await temporaryProject()
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-connection'],
    })

    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    const map = decodeJson(
      Schema.Struct({
        sources: Schema.Array(Schema.String),
        sourcesContent: Schema.optionalKey(Schema.Array(Schema.NullOr(Schema.String))),
      }),
      await readFile(resolve(root, 'dist/client.js.map'), 'utf8'),
    )
    expect(code).toMatch(/window\.__ModuleLoader__\.load\(\{\s*id: "@dshx\/fixture-plugin"/)
    expect(code).not.toContain(JSON.stringify(root))
    expect(JSON.stringify(map)).not.toContain(root)
    expect(code).toContain('src/client.tsx')
    expect(code).toContain('require("react/jsx-runtime")')
    expect(code).not.toContain('react.production.min')
    expect(code).toMatch(/sourceMappingURL=client\.js\.map/)
    expect(map.sources.some(source => source.endsWith('/src/client.tsx') || source.endsWith('src/client.tsx'))).toBe(true)
    expect(map.sourcesContent?.some(source => source?.includes('Build. Ship. Observe.') === true)).toBe(true)

    const styles: FakeStyle[] = []
    const document: FakeStyleDocument = {
      querySelector: selector => {
        const match = /^style\[data-([\w-]+)="(.*)"\]$/.exec(selector)
        const key = match?.[1]?.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())
        return styles.find(style => key !== undefined && style.dataset[key] === match?.[2]) ?? null
      },
      createElement: () => ({ dataset: {}, textContent: '' }),
      head: {
        appendChild: style => {
          styles.push(style)
        },
      },
    }
    const registration = Schema.decodeUnknownSync(identifiedRegistrationShape)(captureRegistration(code, { document }))
    expect(registration.id).toBe('@dshx/fixture-plugin')
    expect(styles).toHaveLength(0)

    const requireModule = (id: string) => {
      if (id === 'react') {
        const context = { Provider: 'provider' }
        return {
          createContext: () => context,
          createElement: <Type, Props extends object | null, Child>(type: Type, props: Props, child: Child) => ({
            type,
            props: { ...props, children: child },
          }),
          useContext: () => undefined,
          useEffect: () => undefined,
          useMemo: <Value>(factory: () => Value) => factory(),
          useState: <Value>(value: Value) => [value, () => undefined],
        }
      }
      if (id === 'react/jsx-runtime') {
        return {
          jsx: <Type, Props>(type: Type, props: Props) => ({ type, props }),
          jsxs: <Type, Props>(type: Type, props: Props) => ({ type, props }),
        }
      }
      throw new Error(`unexpected require: ${id}`)
    }
    const plugin = registration.factory(requireModule)
    registration.factory(requireModule)
    expect(styles).toHaveLength(2)
    const [marker, sheet] = styles
    expect(marker?.dataset.plugin).toBe('@dshx/fixture-plugin')
    expect(marker?.dataset.pluginCss).toBe('@dshx/fixture-plugin/client.css')
    expect(marker?.textContent).toBe('')
    expect(sheet?.dataset.plugin).toBe('dshx:shared-css')
    expect(sheet?.dataset.dshxSharedCss).toBe(marker?.dataset.dshxCss)
    expect(sheet?.textContent).toContain('background: #101b2a')
    const registered: Array<{ readonly options: unknown; readonly component: unknown }> = []
    if (!isClientPlugin(plugin)) throw new Error('The built client module did not export a Client plugin.')
    expect(plugin.name).toBe('@dshx/fixture-plugin')
    expect(plugin.inject).toEqual(['slots', 'connection'])
    await plugin.apply({
      slots: {
        inject: <Registration>(_name: string, register: () => Registration) => register(),
        register: <Options, Component>(options: Options, component: Component) => {
          registered.push({ options, component })
          return component
        },
      },
    })
    expect(registered).toHaveLength(1)
    const component = Schema.decodeUnknownSync(FunctionSchema)(registered[0]?.component)
    const element = Schema.decodeUnknownSync(
      Schema.Struct({ type: Schema.Unknown, props: Schema.Struct({ children: Schema.Struct({ type: Schema.Unknown }) }) }),
    )(component())
    expect(element.type).toBe('provider')
    expect(element.props.children.type).toBeTypeOf('function')
  })

  it('adapts a defineClient default export and keeps the logical name in the bundle', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        'export default defineClient({',
        "  name: 'explicit-client',",
        "  inject: ['remote', 'remote'],",
        '  setup() {},',
        '})',
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      logicalName: 'logical-client',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).not.toMatch(/(?:from|require)\(["']dshx\/client/)
    const registration = evaluateClientRegistration(code)
    const plugin = Schema.decodeUnknownSync(clientPluginShape)(registration.factory(() => ({})))
    expect(plugin.name).toBe('explicit-client')
    expect(plugin.inject).toEqual(['remote'])
  })

  it('fails before runtime when setup uses locale without a defineClient service injection', async () => {
    const root = await temporaryProject()
    const entry = resolve(root, 'src/client.tsx')
    await writeFile(
      entry,
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        "export default defineClient({ inject: ['slots'], setup(ctx) { ctx.locale.register('demo', {}) } })",
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-locale'],
      }),
    ).rejects.toMatchObject({
      code: 'DSHX1204',
      file: expect.stringContaining('/src/client.tsx'),
      hint: expect.stringContaining('defineClient'),
    })
  })

  it('requires the Locale provider package edge for declarative locale contributions', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient, defineLocale } from '@dshfiles/dshx/client'",
        "const copy = defineLocale('demo', { zh: { title: '标题' }, en: { title: 'Title' } })",
        "export default defineClient({ locales: [copy], setup({ locale }) { locale.bind('demo') } })",
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
      }),
    ).rejects.toMatchObject({
      code: 'DSHX1203',
      hint: expect.stringContaining('@deepseek-ai/dsh-client-locale'),
    })

    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-locale'],
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    const registration = evaluateClientRegistration(code)
    expect(Schema.decodeUnknownSync(clientPluginShape)(registration.factory(() => ({}))).inject).toEqual(['locale', 'slots'])
  })

  it('builds declarative locales through the virtual Client API without a duplicate service injection', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient, defineLocale } from '@dshfiles/dshx/client'",
        "const copy = defineLocale('demo', { zh: { title: '标题' }, en: { title: 'Title' } })",
        "export default defineClient({ locales: [copy], setup(ctx) { return ctx.locale.bind('demo') } })",
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
      }),
    ).rejects.toMatchObject({
      code: 'DSHX1203',
      message: expect.stringContaining('defineLocale'),
      hint: expect.stringContaining('@deepseek-ai/dsh-client-locale'),
    })

    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-locale'],
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).not.toContain("require('@deepseek-ai/dsh-client-locale")
    const registration = evaluateClientRegistration(code)
    const plugin = Schema.decodeUnknownSync(clientPluginShape)(registration.factory(() => ({})))
    expect(plugin.inject).toEqual(['locale', 'slots'])
    const register = vi.fn(() => vi.fn())
    const bind = vi.fn()
    plugin.apply({
      effect: <Result>(callback: () => Result) => callback(),
      locale: { register, bind },
    })
    expect(register).toHaveBeenCalledWith('demo', {
      zh: { title: '标题' },
      en: { title: 'Title' },
    })
    expect(bind).toHaveBeenCalledWith('demo')
  })

  it('fails the build when a dock reuses a shipped Slot id', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        'const Dock = (): null => null',
        'export default defineClient({ inject: ["slots"], setup(ctx) { ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({ name: "conversation.input.dock", id: "queue", order: 20 }, Dock)) } })',
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/phase-a-fixture',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-ui-conversation'],
      }),
    ).rejects.toMatchObject({
      code: 'DSHX1206',
      message: expect.stringContaining('conversation.input.dock'),
      file: expect.stringContaining('/src/client.tsx'),
    })
  })

  it('fails the build when a Client replaces the sidebar shell without a registration key', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        'const Sidebar = (): null => null',
        "export default defineClient({ inject: ['slots'], setup(ctx) { ctx.slots.register({ name: 'sidebar' }, Sidebar) } })",
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/sidebar-replacement-fixture',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
      }),
    ).rejects.toMatchObject({
      code: 'DSHX1206',
      message: expect.stringContaining('ui-sidebar'),
      hint: expect.stringContaining('inner Slots'),
    })
  })

  it('accepts a dock that takes a distinct Slot id', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        'const Dock = (): null => null',
        'export default defineClient({ inject: ["slots"], setup(ctx) { ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({ name: "conversation.input.dock", id: "fixture-dock", order: 21 }, Dock)) } })',
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/phase-a-fixture',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-ui-conversation'],
      }),
    ).resolves.toEqual(expect.objectContaining({ face: 'client' }))
  })

  it('finds Slot registrations that a Client entry reaches through its imports', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        "import { registerDock } from './dock.js'",
        'export default defineClient({ inject: ["slots"], setup(ctx) { registerDock(ctx) } })',
        '',
      ].join('\n'),
    )
    await writeFile(
      resolve(root, 'src/dock.ts'),
      [
        'const Dock = (): null => null',
        'export const registerDock = (ctx: { slots: { inject: (slot: string, register: () => unknown) => void } }): void => {',
        '  ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({ name: "conversation.input.dock", id: "queue" }, Dock))',
        '}',
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/phase-a-fixture',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-ui-conversation'],
      }),
    ).rejects.toMatchObject({ code: 'DSHX1206' })
  })

  it('permits reusing a shipped id when the entry declares a shadowing priority', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        'export default defineClient({ inject: ["slots"], setup(ctx) {',
        '  ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({ name: "conversation.input.dock", id: "queue", priority: -1 }, Dock))',
        '} })',
        'const Dock = (): null => null',
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/phase-a-fixture',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-ui-conversation'],
      }),
    ).resolves.toEqual(expect.objectContaining({ face: 'client' }))
  })

  it('fails before runtime when setup uses ctx.sessions without declaring it', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      ["import { defineClient } from '@dshfiles/dshx/client'", 'export default defineClient({ setup(ctx) { ctx.sessions.scope("s") } })', ''].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/phase-a-fixture',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-api-session-controller'],
      }),
    ).rejects.toMatchObject({
      code: 'DSHX1204',
      hint: expect.stringContaining('defineClient'),
    })
  })

  it('requires the provider package edge for every declared setup service', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        'export default defineClient({ inject: ["slots", "sessions"], setup(ctx) { ctx.sessions.scope("s"); ctx.slots.inject("main", () => null) } })',
        '',
      ].join('\n'),
    )

    await expect(
      buildClient({
        packageId: '@dshx/phase-a-fixture',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-ui-conversation'],
      }),
    ).rejects.toMatchObject({
      code: 'DSHX1203',
      hint: expect.stringContaining('@deepseek-ai/dsh-api-session-controller'),
    })
  })

  it('accepts a setup that declares the services it uses', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        'export default defineClient({ inject: ["slots", "sessions"], setup(ctx) { ctx.sessions.scope("s"); ctx.slots.inject("main", () => null) } })',
        '',
      ].join('\n'),
    )

    await buildClient({
      packageId: '@dshx/phase-a-fixture',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-api-session-controller', '@deepseek-ai/dsh-client-ui-conversation'],
    })
    const registration = evaluateClientRegistration(await readFile(resolve(root, 'dist/client.js'), 'utf8'))
    expect(Schema.decodeUnknownSync(clientPluginShape)(registration.factory(() => ({}))).inject).toEqual(['slots', 'sessions'])
  })

  it('applies the same setup-service validation to the dev watcher', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      ["import { defineClient } from '@dshfiles/dshx/client'", "export default defineClient({ inject: ['slots'], setup(ctx) { return ctx.locale } })", ''].join(
        '\n',
      ),
    )
    await expect(
      watchClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-locale'],
      }),
    ).rejects.toMatchObject({ code: 'DSHX1204' })
  })

  it('does not infer setup services when a later object spread can replace setup', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        'const dynamic = Math.random() > 2 ? { setup() {} } : {}',
        'export default defineClient({ setup(ctx) { return ctx.locale }, ...dynamic })',
        '',
      ].join('\n'),
    )
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-ui-conversation'],
      }),
    ).resolves.toEqual(expect.objectContaining({ face: 'client' }))
  })

  it('fails a retained Conversation component without its official provider package edge', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        "const contribution = { marker: 'dshx.conversation-component.v1' }",
        'export default defineClient({ conversations: [contribution] })',
        '',
      ].join('\n'),
    )
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: [],
      }),
    ).rejects.toMatchObject({
      code: 'DSHX1203',
      hint: expect.stringContaining('@deepseek-ai/dsh-client-ui-conversation'),
    })
  })

  it('does not require Conversation provider edges when a component contract is tree-shaken', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        "import { defineConversation } from '@dshfiles/dshx/experimental/conversation'",
        'void defineConversation',
        'export default defineClient({ setup() {} })',
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
  })

  it('does not require Conversation provider edges for a retained contract without a component contribution', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        "import { defineConversation } from '@dshfiles/dshx/experimental/conversation'",
        'const review = defineConversation({',
        "  kind: 'review-job',",
        "  events: { 'review/job-started': { role: 'start', id: () => 'review-job' } },",
        '})',
        'export default defineClient({ name: review.kind })',
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
  })

  it('does not require Conversation provider edges for an empty contribution list', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      ["import { defineClient } from '@dshfiles/dshx/client'", 'export default defineClient({ conversations: [] })', ''].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
  })

  it('resolves an indirect defineClient config before requiring Conversation providers', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        "const config = { name: 'indirect-client', slots: [] }",
        'export default defineClient(config)',
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
  })

  it('embeds the same API contract validation in the lazy Client factory', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineApi, method } from '@dshfiles/dshx/api'",
        "import { defineClient } from '@dshfiles/dshx/client'",
        "const invalid = defineApi({ id: 'invalid/id', version: 1, methods: { get: method() } })",
        'export default defineClient({ api: invalid })',
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    const registration = evaluateClientRegistration(code)
    expect(() => registration.factory(() => ({}))).toThrow('Invalid API id')
    expect(code).not.toContain('@dshfiles/dshx/api')
  })

  it('embeds the package Loader row ids as Plugins page settings namespaces', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/client.tsx'), "import { defineClient } from '@dshfiles/dshx/client'; export default defineClient({})")
    const options = { packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' }
    await buildClient(options)
    expect(await readFile(resolve(root, 'dist/client.js'), 'utf8')).toMatch(/"pluginPageNamespaces":\s*\[\s*"dshx-fixture"\s*\]/)

    await writeFile(
      resolve(root, 'src/client.tsx'),
      "export const inject = ['slots']; export function apply(ctx) { ctx.slots.register({ name: 'plugins.bundle.config', key: '@dshx/fixture-plugin' }, () => null) }",
    )
    await buildClient(options)
    expect(await readFile(resolve(root, 'dist/client.js'), 'utf8')).toMatch(/"pluginPageNamespaces":\s*\[\]/)
  })

  it('refuses a dsh.client.inject edge one typo away from an installed package', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/client.tsx'), "import { defineClient } from '@dshfiles/dshx/client'; export default defineClient({})")
    const options = { packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' }
    await expect(buildClient({ ...options, inject: ['@deepseek-ai/dsh-client-ui-setings'] })).rejects.toMatchObject({
      code: 'DSHX1207',
      message: expect.stringContaining('"@deepseek-ai/dsh-client-ui-settings"'),
    })
    await expect(buildClient({ ...options, inject: ['@deepseek-ai/dsh-client-ui-settings', '@acme/provider-from-the-installation'] })).resolves.toBeDefined()
  })

  it('preserves native named Client exports and Config', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "export const name = 'native-client'",
        "export const inject = ['slots']",
        'export const Config = { marker: true }',
        'export function apply(ctx, config) { ctx.received = config }',
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      logicalName: 'logical-client',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    const registration = evaluateClientRegistration(code)
    const plugin = Schema.decodeUnknownSync(clientPluginShape)(registration.factory(() => ({})))
    const config = { enabled: true }
    const context: ApplyContext = {}
    plugin.apply(context, config)
    expect(plugin.name).toBe('native-client')
    expect(plugin.inject).toEqual(['slots'])
    expect(plugin.Config).toEqual({ marker: true })
    expect(context.received).toBe(config)
  })

  it('rejects a Node builtin in the client graph', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/client.tsx'), "import { readFile } from 'node:fs/promises'\nexport const apply = readFile\n")
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
      }),
    ).rejects.toThrow('DSHX1201')
  })

  it('rejects an undeclared DSH value import', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/client.tsx'), "import value from '@deepseek-ai/dsh-client-ui-layout/client'\nexport const apply = value\n")
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
      }),
    ).rejects.toThrow('DSHX1202')
  })

  it('preserves an explicitly declared module request as an exact require', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/client.tsx'), "import { marker } from '@deepseek-ai/dsh-client-ui-layout/client'\nexport const apply = marker\n")
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      external: ['@deepseek-ai/dsh-client-ui-layout/client'],
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).toContain('require("@deepseek-ai/dsh-client-ui-layout/client")')
  })

  it('infers settingsScope from a retained useSettings hook after tree-shaking', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient, defineSlot, useSettings } from '@dshfiles/dshx/client'",
        "import { defineSettings } from '@dshfiles/dshx/settings'",
        "const schema = Object.assign(value => value, { toJSON: () => ({ type: 'object' }) })",
        "const settings = defineSettings({ namespace: 'fixture', schema })",
        'function Status() {',
        '  const state = useSettings(settings)',
        '  return <div>{String(state.value)}</div>',
        '}',
        "export default defineClient({ slots: [defineSlot('status', { component: Status })] })",
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-ui-settings'],
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).not.toContain('dshx.settings-hook.v1')
    expect(code).toContain('settingsCapability: true')
    expect(code).not.toContain('@dshfiles/dshx/settings')

    const registration = evaluateClientRegistration(code)
    const plugin = Schema.decodeUnknownSync(clientPluginShape)(
      registration.factory((id: string) => {
        if (id === 'react') return {}
        if (id === 'react/jsx-runtime') return {}
        throw new Error(`unexpected require: ${id}`)
      }),
    )
    expect(plugin.inject).toEqual(['slots', 'configForms'])
  })

  it('infers settingsScope from observeSettings in a plugin setup', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient, observeSettings } from '@dshfiles/dshx/client'",
        "import { defineSettings } from '@dshfiles/dshx/settings'",
        "const schema = Object.assign(value => value, { toJSON: () => ({ type: 'object' }) })",
        "const settings = defineSettings({ namespace: 'fixture', schema })",
        'export default defineClient({ setup(ctx) { observeSettings(ctx, settings).subscribe(() => {}) } })',
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-ui-settings'],
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).toContain('settingsCapability: true')
    expect(code).not.toContain('@dshfiles/dshx/settings')
  })

  it('does not infer Settings when an imported hook is removed by tree-shaking', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      ["import { defineClient, useSettings } from '@dshfiles/dshx/client'", 'void useSettings', 'export default defineClient({ setup() {} })', ''].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).not.toContain('dshx.settings-hook.v1')
    expect(code).toContain('settingsCapability: false')
  })

  it('fails a retained Settings hook without its official provider package edge', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient, useSettings } from '@dshfiles/dshx/client'",
        "const contract = { namespace: 'fixture' }",
        'function Status() { useSettings(contract); return null }',
        'export default defineClient({ setup() { return Status() } })',
        '',
      ].join('\n'),
    )
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
      }),
    ).rejects.toThrow('DSHX1203')
  })

  it('keeps the ModuleLoader protocol and inferred capabilities in a minified build', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineApi, method } from '@dshfiles/dshx/api'",
        "import { defineClient, defineSlot, useApi } from '@dshfiles/dshx/client'",
        "const status = defineApi({ id: 'status', version: 1, methods: { get: method() } })",
        'function Status() { useApi(status); return null }',
        "export default defineClient({ slots: [defineSlot('status', { component: Status })] })",
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-connection'],
      minify: true,
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).not.toContain('__DSHX_CLIENT_API_CAPABILITY__')
    expect(code).not.toContain('__DSHX_CLIENT_SETTINGS_CAPABILITY__')
    expect(code).toMatch(/apiCapability:(?:true|!0)/)
    expect(code).not.toContain('\n  ')
  })

  it('folds CSS into a minified factory before its return', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/client.css'), '.fixture-root { color: red; }\n')
    await writeFile(
      resolve(root, 'src/client.tsx'),
      ["import './client.css'", "import { defineClient } from '@dshfiles/dshx/client'", 'export default defineClient({})', ''].join('\n'),
    )
    await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist', minify: true })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).toMatch(/fixture-root[^]*return [^;{}]*\.exports\}\}\)/)
  })

  it('infers Connection from a retained useApi hook without Client api/apis', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineApi, method } from '@dshfiles/dshx/api'",
        "import { defineClient, defineSlot, useApi } from '@dshfiles/dshx/client'",
        "const status = defineApi({ id: 'status', version: 1, methods: { get: method() } })",
        'function Status() { useApi(status); return null }',
        "export default defineClient({ slots: [defineSlot('status', { component: Status })] })",
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-connection'],
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).not.toContain('dshx.api-hook.v1')
    expect(code).toContain('apiCapability: true')
    expect(code).not.toContain('@dshfiles/dshx/api')
    expect(code).not.toContain('@dshfiles/dshx/client')
    expect(code).not.toMatch(/require\(["']@deepseek-ai\/dsh-client-connection(?:\/client)?["']\)/)

    const registration = evaluateClientRegistration(code)
    const plugin = Schema.decodeUnknownSync(clientPluginShape)(registration.factory(() => ({})))
    expect(plugin.inject).toEqual(['slots', 'connection'])
  })

  it('infers Connection when useApiQuery retains useApi internally', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineApi, method } from '@dshfiles/dshx/api'",
        "import { defineClient, defineSlot, useApiQuery } from '@dshfiles/dshx/client'",
        "const status = defineApi({ id: 'status', version: 1, methods: { get: method() } })",
        "function Status() { useApiQuery(status, 'get'); return null }",
        "export default defineClient({ slots: [defineSlot('status', { component: Status })] })",
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-connection'],
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).not.toContain('dshx.api-hook.v1')
    expect(code).toContain('apiCapability: true')
  })

  it('does not infer API capability from an import removed by tree-shaking', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      ["import { defineClient, useApi } from '@dshfiles/dshx/client'", 'void useApi', 'export default defineClient({ setup() {} })', ''].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).not.toContain('dshx.api-hook.v1')
    expect(code).toContain('apiCapability: false')
  })

  it('derives capabilities from retained module metadata rather than marker-like user strings', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        "export const labels = ['dshx.api-hook.v1', 'dshx.settings-hook.v1']",
        'export default defineClient({ setup() { return labels.length } })',
        '',
      ].join('\n'),
    )
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
    const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(code).toContain('dshx.api-hook.v1')
    expect(code).toContain('apiCapability: false')
    expect(code).toContain('settingsCapability: false')
  })

  it('runs user transforms inside the bounded Vite kernel', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/client.tsx'), "export const name = 'transform-before'\nexport function apply() {}\n")
    const plugin: Plugin = {
      name: 'test-transform',
      transform(code, id) {
        return id.endsWith('/src/client.tsx') ? code.replace('transform-before', 'transform-after') : null
      },
    }
    const report = await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      vite: { plugins: [[false, plugin]] },
    })
    expect(await readFile(resolve(root, 'dist/client.js'), 'utf8')).toContain('transform-after')
    expect(report).toMatchObject({ face: 'client', entryFile: 'client.js' })
    expect(report.output).toEqual(expect.arrayContaining([{ fileName: 'client.d.ts', type: 'declaration' }]))
    expect(await readFile(resolve(root, 'dist/client.d.ts'), 'utf8')).toContain('export declare function apply(ctx: Context')
  })

  it('inlines local resources and leaves no standalone assets', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="2" cy="2" r="2"/></svg>')
    await writeFile(resolve(root, 'src/client.tsx'), "import icon from './icon.svg'\nexport const name = icon\nexport function apply() {}\n")
    const report = await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
    expect(await readFile(resolve(root, 'dist/client.js'), 'utf8')).toContain('data:image/svg+xml')
    expect(report.output.filter(item => item.type === 'asset' && !item.fileName.endsWith('.map'))).toEqual([])
  })

  it('rejects protected config overrides and unsupported emitted assets', async () => {
    const root = await temporaryProject()
    const override: Plugin = {
      name: 'override-target',
      config: () => ({ build: { target: 'es2018' } }),
    }
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        vite: { plugins: [override] },
      }),
    ).rejects.toThrow('DSHX1403')

    const emit: Plugin = {
      name: 'emit-asset',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'unsupported.txt',
          source: 'nope',
        })
      },
    }
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-connection'],
        vite: { plugins: [emit] },
      }),
    ).rejects.toThrow('DSHX1102')

    const corrupt: Plugin = {
      name: 'corrupt-client-protocol',
      renderChunk: () => 'module.exports = {}',
    }
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        inject: ['@deepseek-ai/dsh-client-connection'],
        vite: { plugins: [corrupt] },
      }),
    ).rejects.toThrow('DSHX1101')
  })

  it('rejects dev-server-only plugins from build-watch', async () => {
    const root = await temporaryProject()
    await expect(
      watchClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
        vite: { plugins: [{ name: 'serve-only', apply: 'serve' }] },
      }),
    ).rejects.toThrow('DSHX1402')
  })

  it('allows a build plugin to expose an unused configureServer hook', async () => {
    const root = await temporaryProject()
    const configureServer = vi.fn()
    const watcher = await watchClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-connection'],
      vite: {
        plugins: [
          {
            name: 'build-with-optional-server-hook',
            configureServer,
            transform: () => null,
          },
        ],
      },
    })
    await watcher.close()
    expect(configureServer).not.toHaveBeenCalled()
  })

  it('fails a retained API hook without its official provider package edge', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/client.tsx'),
      [
        "import { defineApi, method } from '@dshfiles/dshx/api'",
        "import { defineClient, useApi } from '@dshfiles/dshx/client'",
        "const status = defineApi({ id: 'status', version: 1, methods: { get: method() } })",
        'function Status() { useApi(status); return null }',
        'export default defineClient({ setup() { return Status() } })',
        '',
      ].join('\n'),
    )
    await expect(
      buildClient({
        packageId: '@dshx/fixture-plugin',
        root,
        entry: 'src/client.tsx',
        outDir: 'dist',
      }),
    ).rejects.toThrow('DSHX1203')
  })

  it('shares supplier modules and the supplier sheet through the module table', async () => {
    const project = async (name: string, client: string, external: readonly string[]): Promise<string> => {
      const root = await mkdtemp(resolve(tmpdir(), 'dshx-shared-'))
      temporaryDirectories.push(root)
      await mkdir(resolve(root, 'src'), { recursive: true })
      await mkdir(resolve(root, 'node_modules/shared-lib'), { recursive: true })
      await writeFile(
        resolve(root, 'package.json'),
        JSON.stringify({ name, version: '0.0.0', type: 'module', dsh: { client: { platform: 'web', inject: [], external } } }),
      )
      await writeFile(resolve(root, 'node_modules/shared-lib/package.json'), JSON.stringify({ name: 'shared-lib', type: 'module', exports: './index.js' }))
      await writeFile(resolve(root, 'node_modules/shared-lib/index.js'), `export const named = 'named-from-${name}'\nexport default 'default-from-${name}'\n`)
      await writeFile(resolve(root, 'src/client.css'), '.shared-sheet { color: #123456 }\n')
      await writeFile(resolve(root, 'src/client.ts'), client)
      return root
    }
    const supplierRoot = await project(
      '@dshx/shared-runtime',
      "import { defineClient } from '@dshfiles/dshx/client'\nimport './client.css'\nexport default defineClient({ setup() {} })\n",
      [],
    )
    await buildClient({ packageId: '@dshx/shared-runtime', root: supplierRoot, entry: 'src/client.ts', outDir: 'dist', sharedRuntime: ['shared-lib'] })
    const manifest = decodeJson(
      Schema.Struct({ supplier: Schema.String, modules: Schema.Record(Schema.String, Schema.Array(Schema.String)), cssHash: Schema.String }),
      await readFile(resolve(supplierRoot, 'dist/shared-runtime.json'), 'utf8'),
    )
    expect(manifest).toMatchObject({ supplier: '@dshx/shared-runtime', modules: { 'shared-lib': ['default', 'named'] } })
    expect(manifest.cssHash).toMatch(/^[0-9a-f]{16}$/)
    // A supplier that also serves a DSHX Client runtime snapshot must not stop a consumer that inlines its own.
    const runtimeKey = `@dshfiles/dshx/client-runtime/${'0'.repeat(20)}/client/define.js`
    await writeFile(
      resolve(supplierRoot, 'dist/shared-runtime.json'),
      JSON.stringify({ ...manifest, modules: { ...manifest.modules, [runtimeKey]: ['ClientContributionModel'] } }),
    )

    const consumerClient = [
      "import { defineClient } from '@dshfiles/dshx/client'",
      "import fallback, { named } from 'shared-lib'",
      "import './client.css'",
      'globalThis.probe = [fallback, named]',
      'export default defineClient({ setup() {} })',
      '',
    ].join('\n')
    const consumerRoot = await project('@dshx/consumer', consumerClient, ['@dshx/shared-runtime'])
    await mkdir(resolve(consumerRoot, 'node_modules/@dshx'), { recursive: true })
    await symlink(supplierRoot, resolve(consumerRoot, 'node_modules/@dshx/shared-runtime'), 'dir')
    const consumerOptions = { packageId: '@dshx/consumer', root: consumerRoot, entry: 'src/client.ts', outDir: 'dist', shared: '@dshx/shared-runtime' }
    await expect(buildClient(consumerOptions)).rejects.toMatchObject({ code: 'DSHX1208' })
    await buildClient({ ...consumerOptions, external: ['@dshx/shared-runtime'] })
    const consumerCode = await readFile(resolve(consumerRoot, 'dist/client.js'), 'utf8')
    expect(consumerCode).toContain('require("@dshx/shared-runtime")')
    expect(consumerCode).not.toContain('named-from-@dshx/consumer')
    expect(consumerCode).not.toContain('#123456')

    const factories = new Map<string, ModuleFactory>()
    const materialized = new Map<string, ModuleExports | undefined>()
    const requireModule: ModuleRequire = id => {
      if (!materialized.has(id)) materialized.set(id, factories.get(id)?.(requireModule))
      return materialized.get(id)
    }
    const styles: Array<{ dataset: Record<string, string>; textContent: string }> = []
    const sandbox = {
      document: {
        querySelector: (selector: string) => {
          const match = /^style\[data-([\w-]+)="(.*)"\]$/.exec(selector)
          const key = match?.[1]?.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())
          return styles.find(style => key !== undefined && style.dataset[key] === match?.[2]) ?? null
        },
        createElement: () => ({ dataset: {}, textContent: '' }),
        head: { appendChild: (style: { dataset: Record<string, string>; textContent: string }) => styles.push(style) },
      },
      window: {
        __ModuleLoader__: {
          load: <Registration>(value: Registration) => {
            const registration = Schema.decodeUnknownSync(identifiedRegistrationShape)(value)
            factories.set(registration.id, registration.factory)
          },
        },
      },
      globalThis: {},
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(await readFile(resolve(supplierRoot, 'dist/client.js'), 'utf8'), sandbox)
    vm.runInNewContext(consumerCode, sandbox)
    requireModule('@dshx/consumer')
    expect('probe' in sandbox ? sandbox.probe : undefined).toEqual(['default-from-@dshx/shared-runtime', 'named-from-@dshx/shared-runtime'])
    expect(styles.map(style => [style.dataset.plugin, style.textContent.includes('#123456')])).toEqual([
      ['@dshx/shared-runtime', false],
      ['dshx:shared-css', true],
      ['@dshx/consumer', false],
    ])
    // The supplier owns the sheet, so the consumer must ship neither the marker hash nor any sheet-derived literal:
    // a class change anywhere must leave this bundle byte-identical.
    expect(styles[2]?.dataset.dshxCss).toBeUndefined()
    expect(consumerCode).not.toContain(manifest.cssHash)
  })

  it('serves a TypeScript-source kit module once to two consumers, also through a relative import inside the kit', async () => {
    // A workspace kit like @dshfiles/plugin-ui: TSX sources Node cannot import, linked into each package.
    const kit = await mkdtemp(resolve(tmpdir(), 'dshx-kit-'))
    temporaryDirectories.push(kit)
    await mkdir(resolve(kit, 'src'), { recursive: true })
    await writeFile(
      resolve(kit, 'package.json'),
      JSON.stringify({ name: 'kit', type: 'module', exports: { './button': './src/button.tsx', './extra': './src/extra.tsx' } }),
    )
    await writeFile(
      resolve(kit, 'src/button.tsx'),
      'export const registry = new Set<string>()\nexport const Button = (label: string): number => registry.add(`${label}-kitbuttonmarker`).size\n',
    )
    await writeFile(resolve(kit, 'src/extra.tsx'), "import { Button } from './button.js'\nexport const Extra = (): number => Button('extra')\n")
    const project = async (name: string, client: string, external: readonly string[]): Promise<string> => {
      const root = await mkdtemp(resolve(tmpdir(), 'dshx-shared-'))
      temporaryDirectories.push(root)
      await mkdir(resolve(root, 'src'), { recursive: true })
      await mkdir(resolve(root, 'node_modules'), { recursive: true })
      await symlink(kit, resolve(root, 'node_modules/kit'), 'dir')
      await writeFile(
        resolve(root, 'package.json'),
        JSON.stringify({ name, version: '0.0.0', type: 'module', dsh: { client: { platform: 'web', inject: [], external } } }),
      )
      await writeFile(resolve(root, 'src/client.ts'), client)
      return root
    }
    const supplierRoot = await project(
      '@dshx/shared-runtime',
      "import { defineClient } from '@dshfiles/dshx/client'\nexport default defineClient({ setup() {} })\n",
      [],
    )
    await buildClient({ packageId: '@dshx/shared-runtime', root: supplierRoot, entry: 'src/client.ts', outDir: 'dist', sharedRuntime: ['kit/button'] })
    const manifest = decodeJson(
      Schema.Struct({ modules: Schema.Record(Schema.String, Schema.Array(Schema.String)) }),
      await readFile(resolve(supplierRoot, 'dist/shared-runtime.json'), 'utf8'),
    )
    expect(manifest.modules['kit/button']).toEqual(['Button', 'registry'])
    const consumer = async (name: string, client: string): Promise<string> => {
      const root = await project(name, client, ['@dshx/shared-runtime'])
      await mkdir(resolve(root, 'node_modules/@dshx'), { recursive: true })
      await symlink(supplierRoot, resolve(root, 'node_modules/@dshx/shared-runtime'), 'dir')
      await buildClient({ packageId: name, root, entry: 'src/client.ts', outDir: 'dist', shared: '@dshx/shared-runtime', external: ['@dshx/shared-runtime'] })
      return readFile(resolve(root, 'dist/client.js'), 'utf8')
    }
    const first = await consumer(
      '@dshx/first',
      "import { defineClient } from '@dshfiles/dshx/client'\nimport { Button, registry } from 'kit/button'\nglobalThis.first = () => [Button('first'), [...registry]]\nexport default defineClient({ setup() {} })\n",
    )
    const second = await consumer(
      '@dshx/second',
      "import { defineClient } from '@dshfiles/dshx/client'\nimport { Extra } from 'kit/extra'\nglobalThis.second = Extra\nexport default defineClient({ setup() {} })\n",
    )
    for (const code of [first, second]) expect(code).not.toContain('kitbuttonmarker')
    const factories = new Map<string, ModuleFactory>()
    const materialized = new Map<string, ModuleExports | undefined>()
    const requireModule: ModuleRequire = id => {
      if (!materialized.has(id)) materialized.set(id, factories.get(id)?.(requireModule))
      return materialized.get(id)
    }
    const sandbox = {
      document: { querySelector: () => null, createElement: () => ({ dataset: {}, textContent: '' }), head: { appendChild: () => undefined } },
      window: {
        __ModuleLoader__: {
          load: <Registration>(value: Registration) => {
            const registration = Schema.decodeUnknownSync(identifiedRegistrationShape)(value)
            factories.set(registration.id, registration.factory)
          },
        },
      },
      globalThis: {},
    }
    sandbox.globalThis = sandbox
    for (const code of [await readFile(resolve(supplierRoot, 'dist/client.js'), 'utf8'), first, second]) vm.runInNewContext(code, sandbox)
    requireModule('@dshx/first')
    requireModule('@dshx/second')
    const probe = Schema.decodeUnknownSync(Schema.Struct({ first: FunctionSchema, second: FunctionSchema }))(sandbox)
    expect(probe.second()).toBe(1)
    const [size, registry] = Schema.decodeUnknownSync(Schema.Tuple([Schema.Number, Schema.Array(Schema.String)]))(probe.first())
    expect(size).toBe(2)
    expect(registry).toEqual(['extra-kitbuttonmarker', 'first-kitbuttonmarker'])
  })

  it('keeps its own sheet when the supplier sheet differs', async () => {
    const supplierRoot = await mkdtemp(resolve(tmpdir(), 'dshx-shared-'))
    temporaryDirectories.push(supplierRoot)
    await mkdir(resolve(supplierRoot, 'src'), { recursive: true })
    await mkdir(resolve(supplierRoot, 'node_modules/shared-lib'), { recursive: true })
    await writeFile(
      resolve(supplierRoot, 'package.json'),
      JSON.stringify({ name: '@dshx/shared-runtime', version: '0.0.0', type: 'module', dsh: { client: { platform: 'web', inject: [], external: [] } } }),
    )
    await writeFile(
      resolve(supplierRoot, 'node_modules/shared-lib/package.json'),
      JSON.stringify({ name: 'shared-lib', type: 'module', exports: './index.js' }),
    )
    await writeFile(resolve(supplierRoot, 'node_modules/shared-lib/index.js'), 'export const named = 1\n')
    await writeFile(
      resolve(supplierRoot, 'src/client.ts'),
      "import { defineClient } from '@dshfiles/dshx/client'\nexport default defineClient({ setup() {} })\n",
    )
    await buildClient({ packageId: '@dshx/shared-runtime', root: supplierRoot, entry: 'src/client.ts', outDir: 'dist', sharedRuntime: ['shared-lib'] })

    const consumerRoot = await mkdtemp(resolve(tmpdir(), 'dshx-shared-'))
    temporaryDirectories.push(consumerRoot)
    await mkdir(resolve(consumerRoot, 'src'), { recursive: true })
    await mkdir(resolve(consumerRoot, 'node_modules/@dshx'), { recursive: true })
    await symlink(supplierRoot, resolve(consumerRoot, 'node_modules/@dshx/shared-runtime'), 'dir')
    await writeFile(
      resolve(consumerRoot, 'package.json'),
      JSON.stringify({
        name: '@dshx/consumer',
        version: '0.0.0',
        type: 'module',
        dsh: { client: { platform: 'web', inject: [], external: ['@dshx/shared-runtime'] } },
      }),
    )
    await writeFile(resolve(consumerRoot, 'src/client.css'), '.own-sheet { color: #654321 }\n')
    await writeFile(
      resolve(consumerRoot, 'src/client.ts'),
      "import { defineClient } from '@dshfiles/dshx/client'\nimport './client.css'\nexport default defineClient({ setup() {} })\n",
    )
    await buildClient({
      packageId: '@dshx/consumer',
      root: consumerRoot,
      entry: 'src/client.ts',
      outDir: 'dist',
      shared: '@dshx/shared-runtime',
      external: ['@dshx/shared-runtime'],
    })
    const code = await readFile(resolve(consumerRoot, 'dist/client.js'), 'utf8')
    expect(code).toContain('#654321')
    expect(code).toContain('require("@dshx/shared-runtime")')
  })

  it('fails with the import chain when a dependency bundles a platform package through a subpath', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'dshx-provided-'))
    temporaryDirectories.push(root)
    const files = {
      'package.json': { name: '@dshx/provided-fixture', type: 'module' },
      'node_modules/react/package.json': { name: 'react', exports: { '.': './index.js', './jsx-dev-runtime': './jsx-dev-runtime.js' } },
      'node_modules/widget-lib/package.json': { name: 'widget-lib', type: 'module', exports: './index.js' },
    }
    for (const [file, content] of Object.entries(files)) {
      await mkdir(resolve(root, file, '..'), { recursive: true })
      await writeFile(resolve(root, file), JSON.stringify(content))
    }
    await writeFile(resolve(root, 'node_modules/react/index.js'), 'module.exports = {}\n')
    await writeFile(resolve(root, 'node_modules/react/jsx-dev-runtime.js'), 'exports.jsxDEV = function jsxDEV() { return "second react copy" }\n')
    await writeFile(resolve(root, 'node_modules/widget-lib/index.js'), "import { jsxDEV } from 'react/jsx-dev-runtime'\nexport const widget = () => jsxDEV()\n")
    await mkdir(resolve(root, 'src'))
    await writeFile(resolve(root, 'src/client.ts'), "import { widget } from 'widget-lib'\nglobalThis.probe = widget()\nexport function apply() {}\n")
    const failure = buildClient({ packageId: '@dshx/provided-fixture', root, entry: 'src/client.ts', outDir: 'dist' })
    await expect(failure).rejects.toMatchObject({ code: 'DSHX1209' })
    await expect(failure).rejects.toThrow(
      'Import chain: virtual:dshx-client-entry -> src/client.ts -> node_modules/widget-lib/index.js -> node_modules/react/jsx-dev-runtime.js',
    )
  })

  it('fails a consumer that bundles a subpath of a shared-runtime package unless it opts into a private copy', async () => {
    const project = async (name: string, client: string, external: readonly string[]): Promise<string> => {
      const root = await mkdtemp(resolve(tmpdir(), 'dshx-provided-'))
      temporaryDirectories.push(root)
      await mkdir(resolve(root, 'src'), { recursive: true })
      await mkdir(resolve(root, 'node_modules/shared-lib'), { recursive: true })
      await writeFile(resolve(root, 'package.json'), JSON.stringify({ name, type: 'module', dsh: { client: { platform: 'web', inject: [], external } } }))
      await writeFile(
        resolve(root, 'node_modules/shared-lib/package.json'),
        JSON.stringify({ name: 'shared-lib', type: 'module', exports: { '.': './index.js', './extra': './extra.js' } }),
      )
      await writeFile(resolve(root, 'node_modules/shared-lib/index.js'), "export const named = 'shared'\n")
      await writeFile(resolve(root, 'node_modules/shared-lib/extra.js'), "export const extra = 'private-extra-copy'\n")
      await writeFile(resolve(root, 'src/client.ts'), client)
      return root
    }
    const supplierRoot = await project(
      '@dshx/shared-runtime',
      "import { defineClient } from '@dshfiles/dshx/client'\nexport default defineClient({ setup() {} })\n",
      [],
    )
    await buildClient({ packageId: '@dshx/shared-runtime', root: supplierRoot, entry: 'src/client.ts', outDir: 'dist', sharedRuntime: ['shared-lib'] })
    const consumerRoot = await project(
      '@dshx/consumer',
      "import { named } from 'shared-lib'\nimport { extra } from 'shared-lib/extra'\nglobalThis.probe = [named, extra]\nexport function apply() {}\n",
      ['@dshx/shared-runtime'],
    )
    await mkdir(resolve(consumerRoot, 'node_modules/@dshx'), { recursive: true })
    await symlink(supplierRoot, resolve(consumerRoot, 'node_modules/@dshx/shared-runtime'), 'dir')
    const options = {
      packageId: '@dshx/consumer',
      root: consumerRoot,
      entry: 'src/client.ts',
      outDir: 'dist',
      shared: '@dshx/shared-runtime',
      external: ['@dshx/shared-runtime'],
    }
    await expect(buildClient(options)).rejects.toThrow('shared runtime "@dshx/shared-runtime" provides "shared-lib"')
    await buildClient({ ...options, bundleDependencies: ['shared-lib'] })
    expect(await readFile(resolve(consumerRoot, 'dist/client.js'), 'utf8')).toContain('private-extra-copy')
  })

  it('lets a consumer bundle a contract module of an owned package it also loads', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'dshx-provided-'))
    temporaryDirectories.push(root)
    await mkdir(resolve(root, 'src'), { recursive: true })
    await mkdir(resolve(root, 'node_modules/@dshx/provider/dist'), { recursive: true })
    await writeFile(resolve(root, 'package.json'), JSON.stringify({ name: '@dshx/consumer', type: 'module' }))
    await writeFile(
      resolve(root, 'node_modules/@dshx/provider/package.json'),
      JSON.stringify({ name: '@dshx/provider', type: 'module', exports: { '.': './dist/index.js', './contract': './dist/contract.js' } }),
    )
    await writeFile(resolve(root, 'node_modules/@dshx/provider/dist/contract.js'), "export const contract = 'bundled-contract'\n")
    await writeFile(
      resolve(root, 'src/client.ts'),
      "import { contract } from '@dshx/provider/contract'\nglobalThis.probe = contract\nexport function apply() {}\n",
    )
    await buildClient({ packageId: '@dshx/consumer', root, entry: 'src/client.ts', outDir: 'dist', external: ['@dshx/provider'], inject: ['@dshx/provider'] })
    expect(await readFile(resolve(root, 'dist/client.js'), 'utf8')).toContain('bundled-contract')
  })

  it('does not remove the Host artifact from the shared output directory', async () => {
    const root = await temporaryProject()
    await mkdir(resolve(root, 'dist'), { recursive: true })
    await writeFile(resolve(root, 'dist/host.js'), 'export function apply() {}\n')
    await buildClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-connection'],
    })
    expect(await readFile(resolve(root, 'dist/host.js'), 'utf8')).toBe('export function apply() {}\n')
  })

  it('rewrites the client artifact after a watched source change', async () => {
    const root = await temporaryProject()
    const result = await watchClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-connection'],
    })
    if (!('on' in result) || !('close' in result)) throw new Error('watch build did not return a watcher')
    const events: string[] = []
    result.on('event', event => {
      events.push(event.code)
    })

    const waitForArtifact = async (predicate: (code: string) => boolean): Promise<string> => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        try {
          const code = await readFile(resolve(root, 'dist/client.js'), 'utf8')
          if (predicate(code)) return code
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
        }
        await new Promise(resolveTimer => setTimeout(resolveTimer, 20))
      }
      throw new Error(`timed out waiting for watched Client artifact; events: ${events.join(', ')}`)
    }

    try {
      const first = await waitForArtifact(code => code.includes('Build. Ship. Observe.'))
      // Artifact writes precede the native watcher's END/ready boundary.
      await vi.waitFor(() => expect(events).toContain('END'))
      const sourcePath = resolve(root, 'src/client.tsx')
      const source = await readFile(sourcePath, 'utf8')
      await writeFile(sourcePath, source.replace('Build. Ship. Observe.', 'Build. Ship. Observe. Rebuilt'))
      const second = await waitForArtifact(code => code.includes('Build. Ship. Observe. Rebuilt'))
      expect(first).not.toBe(second)
    } finally {
      await result.close()
    }
  })

  it('reruns setup-service diagnostics on every watched Client rebuild and recovers after a fix', async () => {
    const root = await temporaryProject()
    const sourcePath = resolve(root, 'src/client.tsx')
    const clientSource = (inject: boolean, marker: string) =>
      [
        "import { defineClient } from '@dshfiles/dshx/client'",
        `export default defineClient({ inject: [${inject ? "'slots', 'locale'" : "'slots'"}], setup(ctx) { ctx.locale.register('demo', { marker: '${marker}' }) } })`,
        '',
      ].join('\n')
    await writeFile(sourcePath, clientSource(true, 'initial-locale'))

    const result = await watchClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
      inject: ['@deepseek-ai/dsh-client-locale'],
    })
    const events: Array<{ code: string; error?: unknown }> = []
    result.on('event', event => events.push(event))
    const waitFor = async (predicate: () => boolean | Promise<boolean>, label: string): Promise<void> => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        if (await predicate()) return
        await new Promise(resolveTimer => setTimeout(resolveTimer, 20))
      }
      throw new Error(`timed out waiting for ${label}; events: ${events.map(event => event.code).join(', ')}`)
    }

    try {
      await waitFor(async () => (await readFile(resolve(root, 'dist/client.js'), 'utf8').catch(() => '')).includes('initial-locale'), 'initial Client build')
      await waitFor(() => events.some(event => event.code === 'END'), 'initial watch ready boundary')
      const beforeFailure = events.length
      await writeFile(sourcePath, clientSource(false, 'missing-locale'))
      await waitFor(() => events.slice(beforeFailure).some(event => event.code === 'ERROR'), 'incremental setup-service error')
      const failure = events.slice(beforeFailure).find(event => event.code === 'ERROR')
      expect(String(failure?.error)).toContain('DSHX1204')

      const beforeRecovery = events.length
      await writeFile(sourcePath, clientSource(true, 'fixed-locale'))
      await waitFor(() => events.slice(beforeRecovery).some(event => event.code === 'END'), 'incremental recovery')
      await waitFor(async () => (await readFile(resolve(root, 'dist/client.js'), 'utf8').catch(() => '')).includes('fixed-locale'), 'recovered Client artifact')
    } finally {
      await result.close()
    }
  })

  it('reruns declarative Locale provider diagnostics on watched rebuilds', async () => {
    const root = await temporaryProject()
    const sourcePath = resolve(root, 'src/client.tsx')
    const clientSource = (locales: boolean, marker: string) =>
      locales
        ? [
            "import { defineClient, defineLocale } from '@dshfiles/dshx/client'",
            `const copy = defineLocale('demo', { zh: { title: '${marker}' }, en: { title: '${marker}' } })`,
            'export default defineClient({ locales: [copy] })',
            '',
          ].join('\n')
        : ["import { defineClient } from '@dshfiles/dshx/client'", `export default defineClient({ name: '${marker}' })`, ''].join('\n')
    await writeFile(sourcePath, clientSource(false, 'initial-client'))

    const result = await watchClient({
      packageId: '@dshx/fixture-plugin',
      root,
      entry: 'src/client.tsx',
      outDir: 'dist',
    })
    const events: Array<{ code: string; error?: unknown }> = []
    result.on('event', event => events.push(event))
    const waitFor = async (predicate: () => boolean | Promise<boolean>, label: string): Promise<void> => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        if (await predicate()) return
        await new Promise(resolveTimer => setTimeout(resolveTimer, 20))
      }
      throw new Error(`timed out waiting for ${label}; events: ${events.map(event => event.code).join(', ')}`)
    }

    try {
      await waitFor(async () => (await readFile(resolve(root, 'dist/client.js'), 'utf8').catch(() => '')).includes('initial-client'), 'initial Client build')
      await waitFor(() => events.some(event => event.code === 'END'), 'initial watch ready boundary')
      const beforeFailure = events.length
      await writeFile(sourcePath, clientSource(true, 'missing-provider'))
      await waitFor(() => events.slice(beforeFailure).some(event => event.code === 'ERROR'), 'incremental Locale provider error')
      const failure = events.slice(beforeFailure).find(event => event.code === 'ERROR')
      expect(String(failure?.error)).toContain('DSHX1203')
      expect(String(failure?.error)).toContain('defineLocale')

      const beforeRecovery = events.length
      await writeFile(sourcePath, clientSource(false, 'recovered-client'))
      await waitFor(() => events.slice(beforeRecovery).some(event => event.code === 'END'), 'incremental Locale recovery')
      await waitFor(
        async () => (await readFile(resolve(root, 'dist/client.js'), 'utf8').catch(() => '')).includes('recovered-client'),
        'recovered Client artifact',
      )
    } finally {
      await result.close()
    }
  })
})

describe('client lazy chunks', () => {
  const lazyEntry = [
    "export const name = 'lazy-fixture'",
    'export const inject = []',
    'export const Config = undefined',
    "export function apply() { return import('./heavy').then(module => module.heavy) }",
    '',
  ].join('\n')

  /** The fixture entry exports `apply`, which resolves the lazy module's value. */
  const lazyEntryShape = Schema.Struct({ apply: FunctionSchema })

  /** Like the DSH Module Loader: a chunk's `require(<owner id>)` returns the owner's already-run exports. */
  const loadChunks = (files: Readonly<Record<string, string>>) => {
    const factories = new Map<string, ModuleFactory>()
    const registrationShape = Schema.Struct({ id: Schema.String, chunk: Schema.optional(Schema.String), factory: ModuleFactorySchema })
    for (const code of Object.values(files)) {
      const registration = Schema.decodeUnknownSync(registrationShape)(captureRegistration(code))
      factories.set(registration.chunk ?? 'client.js', registration.factory)
    }
    let ownerExports: ModuleExports | undefined
    const require = Object.assign(
      (spec: string) => {
        if (spec.startsWith('./')) throw new Error(`unexpected synchronous require ${spec}`)
        if (spec === '@dshx/fixture-plugin') return ownerExports
        return {}
      },
      { async: async (spec: string) => factories.get(spec.replace(/^\.\//u, ''))!(require) },
    )
    ownerExports = factories.get('client.js')!(require)
    return { entry: Schema.decodeUnknownSync(lazyEntryShape)(ownerExports), factories, require }
  }

  const chunkOf = (report: Awaited<ReturnType<typeof buildClient>>): string | undefined =>
    report.output.find(item => /^client\.heavy\.[0-9a-f]{8}\.js$/u.test(item.fileName))?.fileName

  it('emits a self-contained chunk loaded through require.async and runs it', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/heavy.ts'), "export const heavy = 'heavy-' + 'lazyonly'.repeat(3)\n")
    await writeFile(resolve(root, 'src/client.tsx'), lazyEntry)
    for (const minify of [false, true]) {
      const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist', minify })
      const chunkFile = report.output.find(item => /^client\.heavy\.[0-9a-f]{8}\.js$/u.test(item.fileName))?.fileName
      expect(chunkFile).toBeDefined()
      expect(report.output.map(item => item.fileName)).toContain(`${chunkFile}.map`)
      const entryCode = await readFile(resolve(root, 'dist/client.js'), 'utf8')
      const chunkCode = await readFile(resolve(root, 'dist', chunkFile!), 'utf8')
      expect(entryCode).not.toContain('lazyonly')
      expect(entryCode).toMatch(new RegExp(`\\.async\\(\\s*["'\`]\\./${chunkFile!.replaceAll('.', '\\.')}["'\`]\\)`, 'u'))
      expect(chunkCode).toMatch(new RegExp(`chunk:\\s*["'\`]${chunkFile!.replaceAll('.', '\\.')}["'\`]`, 'u'))
      expect(chunkCode.match(/\/\/# sourceMappingURL=.*$/gmu)).toEqual([`//# sourceMappingURL=${chunkFile}.map`])
      const { entry } = loadChunks({ entry: entryCode, chunk: chunkCode })
      await expect(entry.apply()).resolves.toBe('heavy-lazyonlylazyonlylazyonly')
      const manifest = decodeJson(Schema.Struct({ sources: Schema.Array(Schema.String) }), await readFile(resolve(root, 'dist/client.js.deps.json'), 'utf8'))
      expect(manifest.sources).toContain('src/heavy.ts')
    }
  })

  it('renames a lazy chunk when its bytes change, so an immutable response cannot stick', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/heavy.ts'), "export const heavy = 'first'\n")
    await writeFile(resolve(root, 'src/client.tsx'), lazyEntry)
    const names = async (): Promise<readonly string[]> =>
      (await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })).output
        .map(item => item.fileName)
        .filter(fileName => /^client\.heavy\.[0-9a-f]{8}\.js$/u.test(fileName))
    const first = await names()
    expect(await names()).toEqual(first)
    await writeFile(resolve(root, 'src/heavy.ts'), "export const heavy = 'second'\n")
    expect(await names()).not.toEqual(first)
  })

  it('emits a chunk that shares a module with the entry and reads the entry instance', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/state.ts'),
      "export const registry = new Map<string, string>()\nexport default { label: 'state' + 'onlymarker' }\nexport const unusedByEntry = () => 'chunk-' + 'reads-unused'\n",
    )
    await writeFile(
      resolve(root, 'src/heavy.ts'),
      "import state, { registry, unusedByEntry } from './state'\nexport const heavy = [registry.get('key') ?? 'missing', state.label, unusedByEntry(), 'lazy' + 'only'].join(' ')\n",
    )
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace('export function apply()', "import { registry } from './state'\nregistry.set('key', 'shared-state')\nexport function apply()"),
    )
    for (const minify of [false, true]) {
      const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist', minify })
      const chunkFile = chunkOf(report)
      expect(chunkFile).toBeDefined()
      const entryCode = await readFile(resolve(root, 'dist/client.js'), 'utf8')
      const chunkCode = await readFile(resolve(root, 'dist', chunkFile!), 'utf8')
      expect(entryCode).not.toContain('lazyonly')
      // One copy of the shared module, in the entry; the chunk only reads it.
      expect(entryCode).toContain('onlymarker')
      expect(chunkCode).not.toContain('onlymarker')
      const { entry } = loadChunks({ entry: entryCode, chunk: chunkCode })
      await expect(entry.apply()).resolves.toBe('shared-state stateonlymarker chunk-reads-unused lazyonly')
    }
  })

  it('shares a module whose exports come through export * from other modules', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/kit-impl.ts'), "export const counter = { n: 0 }\nexport const useThing = () => 'thing-' + String(counter.n)\n")
    await writeFile(resolve(root, 'src/kit-deep.ts'), "export * from './kit-impl'\nexport const deep = 'deep'\n")
    await writeFile(resolve(root, 'src/kit.ts'), "export * from './kit-deep'\nexport const own = 'own'\n")
    await writeFile(resolve(root, 'src/heavy.ts'), "import { deep, own, useThing } from './kit'\nexport const heavy = [useThing(), deep, own].join(' ')\n")
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace('export function apply()', "import { counter, own } from './kit'\ncounter.n = 3\nexport const kit = own\nexport function apply()"),
    )
    const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })
    const chunkFile = chunkOf(report)
    expect(chunkFile).toBeDefined()
    const { entry } = loadChunks({
      entry: await readFile(resolve(root, 'dist/client.js'), 'utf8'),
      chunk: await readFile(resolve(root, 'dist', chunkFile!), 'utf8'),
    })
    await expect(entry.apply()).resolves.toBe('thing-3 deep own')
  })

  it('shares a module that re-exports a virtual module with export *, as plugin-ui/query re-exports a shared-runtime facade', async () => {
    const root = await temporaryProject()
    const virtualLibrary: Plugin = {
      name: 'virtual-library',
      resolveId: source => (source === 'virtual-library' ? '\0virtual-library' : null),
      load: id =>
        id === '\0virtual-library' ? { code: "export const useThing = () => 'virtual-thing'\nexport const other = 1\n", moduleSideEffects: false } : null,
    }
    await writeFile(resolve(root, 'src/kit.ts'), "export * from 'virtual-library'\nexport const registry = new Map<string, string>()\n")
    await writeFile(
      resolve(root, 'src/heavy.ts'),
      "import { registry, useThing } from './kit'\nexport const heavy = `${useThing()} ${registry.get('k') ?? 'missing'}`\n",
    )
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace('export function apply()', "import { registry } from './kit'\nregistry.set('k', 'shared')\nexport function apply()"),
    )
    const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist', vite: { plugins: [virtualLibrary] } })
    const chunkFile = chunkOf(report)
    expect(chunkFile).toBeDefined()
    const { entry } = loadChunks({
      entry: await readFile(resolve(root, 'dist/client.js'), 'utf8'),
      chunk: await readFile(resolve(root, 'dist', chunkFile!), 'utf8'),
    })
    await expect(entry.apply()).resolves.toBe('virtual-thing shared')
  })

  it('emits a lazy chunk own import() targets as sibling chunks instead of inlining them', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/deeper.ts'), "export const deeper = 'deeper' + 'onlymarker'\n")
    await writeFile(resolve(root, 'src/heavy.ts'), "export const heavy = () => import('./deeper').then(module => `heavy+${module.deeper}`)\n")
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace("import('./heavy').then(module => module.heavy)", "import('./heavy').then(module => module.heavy())"),
    )
    for (const minify of [false, true]) {
      const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist', minify })
      const heavyFile = chunkOf(report)
      const deeperFile = report.output.find(item => /^client\.deeper\.[0-9a-f]{8}\.js$/u.test(item.fileName))?.fileName
      expect(heavyFile).toBeDefined()
      expect(deeperFile).toBeDefined()
      const heavyCode = await readFile(resolve(root, 'dist', heavyFile!), 'utf8')
      expect(heavyCode).not.toContain('onlymarker')
      expect(heavyCode).toMatch(new RegExp(`\\.async\\(\\s*["'\`]\\./${deeperFile!.replaceAll('.', '\\.')}["'\`]\\)`, 'u'))
      const { entry } = loadChunks({
        entry: await readFile(resolve(root, 'dist/client.js'), 'utf8'),
        heavy: heavyCode,
        deeper: await readFile(resolve(root, 'dist', deeperFile!), 'utf8'),
      })
      await expect(entry.apply()).resolves.toBe('heavy+deeperonlymarker')
    }
  })

  it('inlines a chunk own import() target that shares a module with that chunk, so nothing runs twice', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/engine.ts'), 'export const engine = { languages: [] as string[] }\n')
    await writeFile(
      resolve(root, 'src/language.ts'),
      "import { engine } from './engine'\nengine.languages.push('yaml')\nexport const registered = () => engine.languages.join(',')\n",
    )
    await writeFile(
      resolve(root, 'src/heavy.ts'),
      "import { engine } from './engine'\nexport const heavy = () => import('./language').then(module => `${module.registered()} ${engine.languages.length}`)\n",
    )
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace("import('./heavy').then(module => module.heavy)", "import('./heavy').then(module => module.heavy())"),
    )
    const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })
    const heavyFile = chunkOf(report)
    expect(heavyFile).toBeDefined()
    expect(report.output.filter(item => item.fileName.startsWith('client.language.'))).toEqual([])
    const { entry } = loadChunks({
      entry: await readFile(resolve(root, 'dist/client.js'), 'utf8'),
      heavy: await readFile(resolve(root, 'dist', heavyFile!), 'utf8'),
    })
    await expect(entry.apply()).resolves.toBe('yaml 1')
  })

  it('shares the dshx client module, which the entry plugin resolves to a virtual module', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/heavy.ts'),
      "import { defineContract } from '@dshfiles/dshx/client'\nexport const heavy = `${typeof defineContract} lazy` + 'only'\n",
    )
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace(
        'export function apply()',
        "import { defineContract } from '@dshfiles/dshx/client'\nexport const contract = defineContract\nexport function apply()",
      ),
    )
    const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })
    const chunkFile = chunkOf(report)
    expect(chunkFile).toBeDefined()
    const chunkCode = await readFile(resolve(root, 'dist', chunkFile!), 'utf8')
    const { entry } = loadChunks({ entry: await readFile(resolve(root, 'dist/client.js'), 'utf8'), chunk: chunkCode })
    await expect(entry.apply()).resolves.toBe('function lazyonly')
  })

  it('binds only the names a chunk reads, so the entry stays tree-shaken', async () => {
    const root = await temporaryProject()
    await writeFile(
      resolve(root, 'src/kit.ts'),
      [
        'export const registry = new Map<string, string>()',
        "export const forChunk = () => 'chunk-' + 'reads'",
        "export const unused = () => 'nobody-' + 'readsthis'",
        '',
      ].join('\n'),
    )
    await writeFile(
      resolve(root, 'src/heavy.ts'),
      "import { forChunk, registry } from './kit'\nexport const heavy = `${forChunk()} ${registry.get('k') ?? 'missing'}`\n",
    )
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace('export function apply()', "import { registry } from './kit'\nregistry.set('k', 'shared')\nexport function apply()"),
    )
    const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })
    const chunkFile = chunkOf(report)
    expect(chunkFile).toBeDefined()
    const entryCode = await readFile(resolve(root, 'dist/client.js'), 'utf8')
    expect(entryCode).not.toContain('readsthis')
    const { entry } = loadChunks({ entry: entryCode, chunk: await readFile(resolve(root, 'dist', chunkFile!), 'utf8') })
    await expect(entry.apply()).resolves.toBe('chunk-reads shared')
  })

  it('shares a CommonJS dependency with the entry as the same module.exports', async () => {
    const root = await temporaryProject()
    await mkdir(resolve(root, 'node_modules/fake-cjs'), { recursive: true })
    await writeFile(resolve(root, 'node_modules/fake-cjs/package.json'), JSON.stringify({ name: 'fake-cjs', version: '1.0.0', main: 'index.js' }))
    await writeFile(resolve(root, 'node_modules/fake-cjs/index.js'), "module.exports = { counter: { n: 0 }, tag: 'cjs' + 'onlymarker' }\n")
    await writeFile(
      resolve(root, 'src/heavy.ts'),
      "import cjs, { counter } from 'fake-cjs'\nexport const heavy = `${cjs.counter.n}/${counter === cjs.counter}`\n",
    )
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace('export function apply()', "import cjs from 'fake-cjs'\ncjs.counter.n = 7\nexport const tag = cjs.tag\nexport function apply()"),
    )
    const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })
    const chunkFile = chunkOf(report)
    expect(chunkFile).toBeDefined()
    const chunkCode = await readFile(resolve(root, 'dist', chunkFile!), 'utf8')
    expect(chunkCode).not.toContain('onlymarker')
    const { entry } = loadChunks({ entry: await readFile(resolve(root, 'dist/client.js'), 'utf8'), chunk: chunkCode })
    await expect(entry.apply()).resolves.toBe('7/true')
  })

  it('fails loudly when a sharing chunk runs without its owner, never with a second copy', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/state.ts'), 'export const registry = new Map<string, string>()\n')
    await writeFile(resolve(root, 'src/heavy.ts'), "import { registry } from './state'\nexport const heavy = registry.size\n")
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace('export function apply()', "import { registry } from './state'\nregistry.set('a', 'b')\nexport function apply()"),
    )
    const chunkFile = chunkOf(await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' }))
    expect(chunkFile).toBeDefined()
    const { factories } = loadChunks({
      entry: await readFile(resolve(root, 'dist/client.js'), 'utf8'),
      chunk: await readFile(resolve(root, 'dist', chunkFile!), 'utf8'),
    })
    // An owner that is missing, or an older owner build without the shared table.
    for (const owner of [undefined, {}]) expect(() => factories.get(chunkFile!)!(() => owner)).toThrow(/@dshx\/fixture-plugin.*rebuild/u)
  })

  it('still inlines a target that the entry also imports statically', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/heavy.ts'), "export const heavy = 'both-' + 'ways'\n")
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace('export function apply()', "export { heavy as eager } from './heavy'\nexport function apply()"),
    )
    const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })
    expect(report.output.filter(item => item.fileName.startsWith('client.heavy.'))).toEqual([])
    const { entry } = loadChunks({ entry: await readFile(resolve(root, 'dist/client.js'), 'utf8') })
    await expect(entry.apply()).resolves.toBe('both-ways')
  })

  it('keeps a target that imports CSS inlined so the entry still owns the sheet', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/heavy.css'), '.heavy { color: red }\n')
    await writeFile(resolve(root, 'src/heavy.ts'), "import './heavy.css'\nexport const heavy = 'styled'\n")
    await writeFile(resolve(root, 'src/client.tsx'), lazyEntry)
    const report = await buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })
    expect(report.output.filter(item => item.fileName.startsWith('client.heavy.'))).toEqual([])
    expect(await readFile(resolve(root, 'dist/client.js'), 'utf8')).toContain('color')
  })

  it('refuses a plugin module duplicated across two lazy chunks', async () => {
    const root = await temporaryProject()
    await writeFile(resolve(root, 'src/state.ts'), 'export const registry = new Map<string, string>()\n')
    await writeFile(resolve(root, 'src/first.ts'), "import { registry } from './state'\nexport const first = registry.size\n")
    await writeFile(resolve(root, 'src/second.ts'), "import { registry } from './state'\nexport const second = registry.size\n")
    await writeFile(
      resolve(root, 'src/client.tsx'),
      lazyEntry.replace("import('./heavy').then(module => module.heavy)", "Promise.all([import('./first'), import('./second')])"),
    )
    await expect(buildClient({ packageId: '@dshx/fixture-plugin', root, entry: 'src/client.tsx', outDir: 'dist' })).rejects.toMatchObject({ code: 'DSHX1105' })
  })
})
