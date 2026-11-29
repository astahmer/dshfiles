import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// Unslop round ten: the `@` menu's heading was raw syntax ("Threads & files · @t: threads · @f: files · @agent: · …").
// The heading is plain words; the prefixes move to a hint line that says what each one narrows to.
const here = dirname(fileURLToPath(import.meta.url))
const locales = readFileSync(resolve(here, 'locales.ts'), 'utf8')
const entry = readFileSync(resolve(here, 'client-entry.ts'), 'utf8')
const value = (key: string): string => new RegExp(`'${key.replace('.', '\\.')}': '([^']*)'`, 'u').exec(locales)?.[1] ?? ''

it('names the @ menu sections in plain words', () => {
  for (const key of ['scope.all', 'scope.thread', 'scope.file']) expect(value(key)).not.toMatch(/@|·/u)
  expect(value('scope.all')).toBe('Threads and files')
})

it('says what each prefix does on the hint line', () => {
  const hint = value('hint.all')
  for (const prefix of ['@t: threads', '@f: files', '@agent: agents', '@skill: skills', '@mcp: MCP servers', '@b: backlog']) expect(hint).toContain(prefix)
  expect(entry).toContain('sectionHint,')
})
