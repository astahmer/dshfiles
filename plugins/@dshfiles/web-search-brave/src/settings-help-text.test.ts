import { describe, expect, it } from 'vitest'
import { braveSearchSettings } from './settings.js'

interface Node {
  readonly meta?: { readonly description?: unknown }
  readonly dict?: Record<string, unknown>
}

/** Every description in the serialized schema, and every field key it declares. */
const read = (): { readonly keys: ReadonlySet<string>; readonly descriptions: readonly string[] } => {
  const refs = Object.values((braveSearchSettings.schema.toJSON() as unknown as { refs: Record<string, Node> }).refs)
  return {
    keys: new Set(refs.flatMap(node => Object.keys(node.dict ?? {}))),
    descriptions: refs.flatMap(node => (typeof node.meta?.description === 'string' ? [node.meta.description] : [])),
  }
}

describe('settings help text (round ten)', () => {
  it('names another setting by its title, never by its raw key', () => {
    const { keys, descriptions } = read()
    const offenders = descriptions.filter(text => [...keys].some(key => /[A-Z]/u.test(key) && text.replace(/`[^`]*`/gu, '').includes(key)))
    expect(offenders).toEqual([])
    expect(descriptions.some(text => text.includes('maxResults'))).toBe(false)
  })
})
