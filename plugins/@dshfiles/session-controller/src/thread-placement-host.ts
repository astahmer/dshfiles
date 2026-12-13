import { VcsProviderService } from '@dshfiles/vcs-provider-port/effect'
import { Effect, Option } from 'effect'
import type { ThreadPlacementIntent, ThreadPlacementResult } from './thread-placement.ts'

interface PlacementRequest {
  readonly projectId: string | undefined
  readonly placement: ThreadPlacementIntent | undefined
  readonly signal: AbortSignal
}
export interface ThreadPlacementPorts {
  readonly pathFor: (projectId: string) => string | undefined
}

/** No provider is touched for existing/default placement; explicit isolation always fails closed. */
export const prepareThreadPlacement = Effect.fnUntraced(function* (ports: ThreadPlacementPorts, input: PlacementRequest) {
  if (input.signal.aborted) return yield* Effect.interrupt
  if (input.placement?.kind !== 'isolated') return { kind: 'ready', workspaceId: input.projectId ?? null, isolated: false } satisfies ThreadPlacementResult
  const projectId = input.projectId
  const path = projectId === undefined ? undefined : ports.pathFor(projectId)
  if (path === undefined || projectId === undefined)
    return {
      kind: 'blocked',
      reason: 'project-unavailable',
      message: 'Isolation needs a registered project. Choose a project and retry, or explicitly choose existing-folder placement.',
    } satisfies ThreadPlacementResult
  const vcs = yield* VcsProviderService
  const provider = yield* vcs.resolve({ path, callerPackageId: '@dshfiles/session-controller' })
  if (input.signal.aborted) return yield* Effect.interrupt
  if (Option.isNone(provider))
    return {
      kind: 'blocked',
      reason: 'provider-unavailable',
      message: 'No available workspace provider claims this project. Enable its VCS provider and retry, or explicitly choose existing-folder placement.',
    } satisfies ThreadPlacementResult
  const provision = yield* provider.value.client
    .provision({ workspaceId: projectId, isolate: true, ...(input.placement.base === undefined ? undefined : { base: input.placement.base }) })
    .pipe(Effect.result)
  if (input.signal.aborted) return yield* Effect.interrupt
  if (provision._tag === 'Failure')
    return { kind: 'blocked', reason: 'destination-refused', message: provision.failure.message } satisfies ThreadPlacementResult
  if (!provision.success.isolated)
    return {
      kind: 'blocked',
      reason: 'provider-unavailable',
      message: 'The provider did not create an isolated workspace. No Session was created. Retry isolation or explicitly choose existing-folder placement.',
    } satisfies ThreadPlacementResult
  return { kind: 'ready', workspaceId: provision.success.workspaceId, isolated: true } satisfies ThreadPlacementResult
})
