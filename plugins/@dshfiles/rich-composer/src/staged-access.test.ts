import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { StagedAccessStore } from './staged-access.ts'

// Unslop round ten R2: on a new thread the access chip opened a menu with every choice disabled ("change it once you
// have sent the first message"). The choice is now staged on the draft and applied when the thread exists.

const memoryStorage = () => {
  let value: Readonly<Record<string, string>> = {}
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next: Readonly<Record<string, string>>) => {
      value = next
      for (const listener of listeners) listener()
      return true
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

describe('file access staged on an unsent thread (round ten R2)', () => {
  it('keeps a choice per thread and clears it when it goes back to the default', () => {
    const store = new StagedAccessStore(memoryStorage())
    store.stage('s1', 'read-only')
    store.stage('s2', 'danger-full-access')
    expect(store.get('s1')).toBe('read-only')
    store.stage('s1', undefined)
    expect(store.get('s1')).toBeUndefined()
    expect(store.get('s2')).toBe('danger-full-access')
  })

  it('applies through /permission once and forgets the choice when it ran', async () => {
    const store = new StagedAccessStore(memoryStorage())
    const run = vi.fn(async () => null)
    store.bind(run)
    store.stage('s1', 'read-only')
    const [first, second] = await Promise.all([store.apply('s1'), store.apply('s1')])
    expect([first, second]).toEqual([null, null])
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('s1', '/permission read-only')
    expect(store.get('s1')).toBeUndefined()
    await expect(store.apply('s1')).resolves.toBeNull()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('reports a failure and keeps the choice, so the first send is refused rather than run with more access', async () => {
    const store = new StagedAccessStore(memoryStorage())
    store.bind(async () => 'session is not open')
    store.stage('s1', 'read-only')
    await expect(store.apply('s1')).resolves.toBe('session is not open')
    expect(store.get('s1')).toBe('read-only')
  })

  it('applies a choice changed while the command ran, not the stale one', async () => {
    const store = new StagedAccessStore(memoryStorage())
    const lines: string[] = []
    store.bind(async (_session, line) => {
      lines.push(line)
      if (lines.length === 1) store.stage('s1', 'danger-full-access')
      return null
    })
    store.stage('s1', 'read-only')
    await expect(store.apply('s1')).resolves.toBeNull()
    expect(lines).toEqual(['/permission read-only', '/permission danger-full-access'])
    expect(store.get('s1')).toBeUndefined()
  })

  it('refuses without a runner instead of pretending it applied', async () => {
    const store = new StagedAccessStore(memoryStorage())
    store.stage('s1', 'read-only')
    await expect(store.apply('s1')).resolves.toMatch(/cannot change file access/u)
  })

  it('lets the chip choose before the first message: no disabled choices, no backwards note', () => {
    const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'mode-chip.tsx'), 'utf8')
    expect(source).not.toContain('disabled={beforeStart}')
    expect(source).not.toContain('once you have sent the first message')
    expect(source).toContain('Applies when you send the first message.')
  })
})
