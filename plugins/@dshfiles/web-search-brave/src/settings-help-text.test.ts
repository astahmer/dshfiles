import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'
import { braveSearchSettings } from './settings.js'

/** Schemastery's serialized graph, as far as this test reads it: each node's description and declared field keys. */
const SerializedSchema = Schema.Struct({
  refs: Schema.Record(
    Schema.String,
    Schema.Struct({
      meta: Schema.optional(Schema.Struct({ description: Schema.optional(Schema.Unknown) })),
      dict: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
})

/** Every description in the serialized schema, and every field key it declares. */
interface SchemaText {
  readonly keys: ReadonlySet<string>
  readonly descriptions: readonly string[]
}

const read = (): SchemaText => {
  const refs = Object.values(Schema.decodeUnknownSync(SerializedSchema)(braveSearchSettings.schema.toJSON()).refs)
  return {
    keys: new Set(refs.flatMap(node => Object.keys(node.dict ?? {}))),
    descriptions: refs.flatMap(node => (typeof node.meta?.description === 'string' ? [node.meta.description] : [])),
  }
}

describe('settings help text (round ten)', () => {
  it('names another setting by its title, never by its raw key', () => {
    const { keys, descriptions } = read()
    expect(keys.size).toBeGreaterThan(0)
    expect(descriptions.length).toBeGreaterThan(0)
    const offenders = descriptions.filter(text => [...keys].some(key => /[A-Z]/u.test(key) && text.replace(/`[^`]*`/gu, '').includes(key)))
    expect(offenders).toEqual([])
    expect(descriptions.some(text => text.includes('maxResults'))).toBe(false)
  })
})
