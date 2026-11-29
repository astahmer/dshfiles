import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Every kit source file. */
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : /\.(tsx?|css)$/u.test(name) ? [path] : []
  })

describe('arbitrary values under the dshx prefix', () => {
  it('never read var(--spacing): the prefixed theme defines --dshx-spacing, so the value is invalid (round ten, Alert icon column)', () => {
    const offenders = files(join(process.cwd(), 'src')).filter(path => readFileSync(path, 'utf8').includes('var(--spacing)'))
    expect(offenders).toEqual([])
  })
})
