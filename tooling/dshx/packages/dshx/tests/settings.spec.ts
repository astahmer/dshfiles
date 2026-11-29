import Schema from '@deepseek-ai/schemastery'
import * as EffectSchema from 'effect/Schema'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { useSettings } from '../src/client/index.js'
import { createHostPlugin } from '../src/host/runtime.js'
import { decodeJson } from '../src/json.js'
import { defineSettings, type SettingFieldTitle, type SettingsState, type SettingsValue } from '../src/settings/index.js'
import { SettingsDefinitionModel } from '../src/settings/define.js'

/** The serialized schema graph, as far as the title test reads it: each node's own title. */
const SerializedTitles = EffectSchema.Struct({
  refs: EffectSchema.Record(
    EffectSchema.String,
    EffectSchema.Struct({
      meta: EffectSchema.optional(
        EffectSchema.Struct({
          title: EffectSchema.optional(EffectSchema.Union([EffectSchema.String, EffectSchema.Record(EffectSchema.String, EffectSchema.String)])),
        }),
      ),
    }),
  ),
})

describe('defineSettings', () => {
  it('preserves namespace, schema identity, defaults, and Host value inference', () => {
    const schema = Schema.object({ showActivity: Schema.boolean().default(true) })
    const contract = defineSettings({ namespace: 'runtime-deck', schema })
    expect(contract.namespace).toBe('runtime-deck')
    expect(contract.schema).toBe(schema)
    expect(contract.applies).toBe('live')
    expectTypeOf<SettingsValue<typeof schema>>().toEqualTypeOf<{ showActivity: boolean }>()
    expectTypeOf(contract.namespace).toEqualTypeOf<string>()
  })

  it('infers a separate redacted Client value while keeping secret fields writable', () => {
    const schema = Schema.object({
      showActivity: Schema.boolean().default(true),
      token: Schema.string().role('secret'),
    })
    const contract = defineSettings({
      namespace: 'runtime-secret',
      schema,
      client: {
        decode(value) {
          if (typeof value !== 'object' || value === null || !('showActivity' in value)) throw new Error('invalid settings')
          return { showActivity: Boolean(value.showActivity) }
        },
      },
    })
    const typecheck = (): void => {
      const state = useSettings(contract)
      expectTypeOf(state).toMatchTypeOf<SettingsState<{ showActivity: boolean; token?: string }, { showActivity: boolean }>>()
      expectTypeOf(state.value).toEqualTypeOf<{ showActivity: boolean } | undefined>()
      void state.set('token', 'write-only')
      void state.unset('token')
      // @ts-expect-error The redacted Client value cannot expose the secret.
      void state.value?.token
    }
    expect(typecheck).toBeTypeOf('function')
  })

  it('names a field with its own title, carried in the serialized schema for the Settings form', () => {
    const whatsNew = Schema.boolean().default(true).extra('title', 'What’s new')
    const localized = Schema.boolean().default(false).extra('title', { en: 'Redact GenAI content', zh: '脱敏 GenAI 内容' })
    const contract = defineSettings({ namespace: 'titled', schema: Schema.object({ whatsNew, redactGenAiContent: localized }) })
    expectTypeOf<Schemastery.Meta['title']>().toEqualTypeOf<SettingFieldTitle | undefined>()
    expect(whatsNew.meta.title).toBe('What’s new')
    const serialized = decodeJson(SerializedTitles, JSON.stringify(contract.schema.toJSON()))
    const titles = Object.values(serialized.refs).flatMap(node => (node.meta?.title === undefined ? [] : [node.meta.title]))
    expect(titles).toEqual(['What’s new', { en: 'Redact GenAI content', zh: '脱敏 GenAI 内容' }])
    expect(contract.schema({})).toEqual({ whatsNew: true, redactGenAiContent: false })
  })

  it('keeps Host-only facets outside the portable contract', () => {
    const schema = Schema.object({ enabled: Schema.boolean().default(true) })
    const contract = defineSettings({ namespace: 'advanced', schema })
    const contribution = contract.host({ setup: () => undefined })
    expect(contribution).toEqual({})
    expect(contract).not.toHaveProperty('setup')
  })

  it('refuses at the type level what DSH 0.2 refuses at activation', () => {
    const schema = Schema.object({ enabled: Schema.boolean().default(true) })
    // @ts-expect-error DSH 0.2 applies every Settings change live.
    const restart = defineSettings({ namespace: 'restart-only', schema, applies: 'restart' })
    const contract = defineSettings({ namespace: 'callbacks', schema })
    // @ts-expect-error Defaults belong in the schema, not a Host base.
    const withBase = contract.host({ base: { enabled: false } })
    // @ts-expect-error Validation belongs in the schema, not a Host callback.
    const withValidate = contract.host({ validate: () => undefined })
    expect(() => createHostPlugin({ settings: [restart] }, { packageId: '@test/plugin' })).toThrow(expect.objectContaining({ code: 'DSHX2002' }))
    expect(() => createHostPlugin({ settings: [withBase] }, { packageId: '@test/plugin' })).toThrow('do not accept base or validate')
    expect(() => createHostPlugin({ settings: [withValidate] }, { packageId: '@test/plugin' })).toThrow('do not accept base or validate')
  })

  it('ignores metadata/callback links and terminates cyclic serialized references', () => {
    const schema = Schema.object({ enabled: Schema.boolean() })
    const callback = vi.fn((value: Schemastery.TypeS<typeof schema>) => value)
    const transformed = Schema.transform(schema, callback)
    expect(SettingsDefinitionModel.schemaContainsSecret(transformed)).toBe(false)
    expect(callback).not.toHaveBeenCalled()
    const recursive: Schema = Schema.lazy(() => Schema.object({ token: Schema.string().role('secret'), children: Schema.array(recursive) }))
    expect(SettingsDefinitionModel.schemaContainsSecret(recursive)).toBe(true)
    // A lazy node is not a supported secret container, even when the cycle passes through an array.
    expect(SettingsDefinitionModel.schemaHasUnsafeSecretPath(recursive)).toBe(true)
    const plain = Schema.object({ enabled: Schema.boolean().description('secret') })
    expect(SettingsDefinitionModel.schemaContainsSecret(plain)).toBe(false)
  })

  it('authenticates only constructor-owned Settings tokens', () => {
    const contract = defineSettings({ namespace: 'owned', schema: Schema.object({}) })
    const contribution = contract.host({})
    expect(SettingsDefinitionModel.isContract(contract)).toBe(true)
    expect(SettingsDefinitionModel.isHostContribution(contribution)).toBe(true)
    for (const value of [null, undefined, {}, { namespace: 'owned', schema: contract.schema }, 1, 'owned']) {
      expect(SettingsDefinitionModel.isContract(value)).toBe(false)
      expect(SettingsDefinitionModel.isHostContribution(value)).toBe(false)
    }
  })

  it('rejects invalid namespaces and diagnoses secret contracts when a Host claims ownership', () => {
    expect(() => defineSettings({ namespace: 'Invalid_Namespace', schema: Schema.object({}) })).toThrow('must match')
    const secret = defineSettings({ namespace: 'secret-owner', schema: Schema.object({ token: Schema.string().role('secret') }) })
    expect(() => createHostPlugin({ settings: [secret] }, { packageId: '@test/plugin' })).toThrow(
      expect.objectContaining({ code: 'DSHX2002', hint: expect.stringContaining('Client-safe') }),
    )
  })

  it('rejects secret traversal through transforms even with a decoder', () => {
    const schema = Schema.transform(Schema.object({ token: Schema.string().role('secret') }), value => value)
    const contract = defineSettings({ namespace: 'unsafe-secret', schema, client: { decode: value => value as { token?: never } } })
    expect(() => createHostPlugin({ settings: [contract] }, { packageId: '@test/plugin' })).toThrow(
      expect.objectContaining({ code: 'DSHX2002', message: expect.stringContaining('unsupported schema path') }),
    )
  })

  it('rejects a secret role placed directly on an unsupported composite node', () => {
    const schema = Schema.union([Schema.object({ token: Schema.string() }), Schema.object({ token: Schema.number() })]).role('secret')
    const contract = defineSettings({ namespace: 'unsafe-union-secret', schema, client: { decode: () => ({}) } })
    expect(() => createHostPlugin({ settings: [contract] }, { packageId: '@test/plugin' })).toThrow(
      expect.objectContaining({ code: 'DSHX2002', message: expect.stringContaining('unsupported schema path') }),
    )
  })

  it('allows safe object/array secret paths and turns undefined decoder results into throws', () => {
    const schema = Schema.object({ entries: Schema.array(Schema.object({ token: Schema.string().role('secret') })) })
    const safe = defineSettings({ namespace: 'safe-secret', schema, client: { decode: () => ({ entries: [] as readonly unknown[] }) } })
    expect(() => createHostPlugin({ settings: [safe] }, { packageId: '@test/plugin' })).not.toThrow()

    const invalid = defineSettings({
      namespace: 'throwing-decoder',
      schema: Schema.object({ enabled: Schema.boolean() }),
      // A mock without an implementation stands in for a JavaScript decoder that returns nothing.
      client: { decode: vi.fn<(value: unknown) => { enabled: boolean }>() },
    })
    expect(() => invalid.client?.decode({ enabled: true })).toThrow('returned undefined')
  })
})
