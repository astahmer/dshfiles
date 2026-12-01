/** Keep the remote row's host/status/actions, suppressing only its proven Session-list mirror. */
export const localSidebarSessionIds = <Id extends string>(input: {
  readonly ids: readonly Id[]
  readonly byId: Readonly<Partial<Record<Id, unknown>>>
  readonly threads: readonly { readonly runtimeId: string; readonly sessionId: string }[]
}): readonly Id[] => {
  // Runs on every sidebar render over every listed Session: with no remote thread nothing can be a mirror, and a
  // per-runtime set answers the rest without serializing a key per Session (270 ms of a 22 s profile).
  if (input.threads.length === 0) return input.ids
  const remoteIdsByRuntime = new Map<string, Set<string>>()
  for (const thread of input.threads) {
    const ids = remoteIdsByRuntime.get(thread.runtimeId)
    if (ids === undefined) remoteIdsByRuntime.set(thread.runtimeId, new Set([thread.sessionId]))
    else ids.add(thread.sessionId)
  }
  return input.ids.filter(id => {
    const row = input.byId[id]
    const runtimeId = row !== null && typeof row === 'object' && 'mirroredRuntimeId' in row ? row.mirroredRuntimeId : undefined
    return typeof runtimeId !== 'string' || remoteIdsByRuntime.get(runtimeId)?.has(id) !== true
  })
}
