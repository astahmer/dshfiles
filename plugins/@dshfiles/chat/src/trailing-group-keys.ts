import type { RenderEntry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatNodeStore } from './native/contract/snapshot.ts'

export const trailingGroupKeys = (entries: readonly RenderEntry[], nodeStore: ChatNodeStore, previous: ReadonlyMap<string, readonly string[]>) => {
  const trailing = new Map<string, readonly string[]>()
  entries.forEach((entry, index) => {
    if (entry.kind !== 'group') return
    const keys: string[] = []
    for (let at = index + 1; at < entries.length; at++) {
      const next = entries[at]
      if (next?.kind !== 'node' || next.groupPart !== undefined || nodeStore.get(next.key)?.kind !== 'tool-call') break
      keys.push(next.key)
    }
    if (keys.length === 0) return
    const cached = previous.get(entry.key)
    trailing.set(entry.key, cached !== undefined && cached.length === keys.length && cached.every((key, at) => key === keys[at]) ? cached : keys)
  })
  return trailing
}
