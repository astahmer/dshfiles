/** Keep the remote row's host/status/actions, suppressing only its proven Session-list mirror. */
export const localSidebarSessionIds = <Id extends string>(input: {
  readonly ids: readonly Id[]
  readonly byId: Readonly<Partial<Record<Id, unknown>>>
  readonly threads: readonly { readonly runtimeId: string; readonly sessionId: string }[]
}): readonly Id[] => {
  const remoteKeys = new Set(input.threads.map(thread => JSON.stringify([thread.runtimeId, thread.sessionId])))
  return input.ids.filter(id => {
    const row = input.byId[id]
    const runtimeId = row !== null && typeof row === 'object' && 'mirroredRuntimeId' in row ? row.mirroredRuntimeId : undefined
    return typeof runtimeId !== 'string' || !remoteKeys.has(JSON.stringify([runtimeId, id]))
  })
}
