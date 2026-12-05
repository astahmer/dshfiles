import type { RenderEntry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatNodeStore } from './native/contract/snapshot.ts'

const sameKeys = (cached: readonly string[], keys: readonly string[]) => cached.length === keys.length && cached.every((key, at) => key === keys[at])

export const trailingGroupKeys = (input: { entries: readonly RenderEntry[]; nodeStore: ChatNodeStore; previous: ReadonlyMap<string, readonly string[]> }) => {
  const trailing = new Map<string, readonly string[]>()
  input.entries.forEach((entry, index) => {
    if (entry.kind !== 'group') return
    const keys: string[] = []
    for (let at = index + 1; at < input.entries.length; at++) {
      const next = input.entries[at]
      if (next?.kind !== 'node' || next.groupPart !== undefined || input.nodeStore.get(next.key)?.kind !== 'tool-call') break
      keys.push(next.key)
    }
    if (keys.length === 0) return
    // The same rows keep the same array, so a group seat re-renders only when its trailing rows change.
    const cached = input.previous.get(entry.key)
    trailing.set(entry.key, cached !== undefined && sameKeys(cached, keys) ? cached : keys)
  })
  return trailing
}
