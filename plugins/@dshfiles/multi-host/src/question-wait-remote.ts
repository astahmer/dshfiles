import type { RemoteStreamHandle, TypertClientRemote, TypertRemoteContribution, TypertRemoteNamespace } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'

export const questionWaitService = 'dshfilesQuestionWait'
const address = z.strictObject({
  runtimeId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(256),
  interactionId: z.string().min(1).max(128),
  callId: z.string().min(1).max(256),
  deliveryId: z.uuid(),
})
const frame = z.strictObject({ remainingMs: z.number().int().nonnegative() })
export type QuestionWaitAddress = z.infer<typeof address>
export type QuestionWaitFrame = z.infer<typeof frame>

/** The same public Typert descriptor registers the plugin Host handler and mounts the real Client carrier. */
export const questionWaitRemote = {
  package: '@dshfiles/multi-host',
  descriptors: [
    {
      id: '@dshfiles/multi-host#dshfilesQuestionWait/attach',
      service: questionWaitService,
      namespace: questionWaitService,
      method: 'attach',
      invocation: { kind: 'direct' },
      mode: 'stream',
      cancellation: { parameter: 'signal' },
      parameters: [{ name: 'address', wire: 'address', source: 'json', codec: { mode: 'strict', create: () => address, typeSymbol: 'QuestionWaitAddress' } }],
      result: { mode: 'strict', create: () => frame, typeSymbol: 'QuestionWaitFrame' },
    },
  ],
} as const satisfies TypertRemoteContribution

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteMap {
    'dshfilesQuestionWait/attach'(address: QuestionWaitAddress, signal: AbortSignal): RemoteStreamHandle<QuestionWaitFrame, never>
  }
  interface TypertRemoteNamespaceMap {
    readonly dshfilesQuestionWait: TypertRemoteNamespace<'dshfilesQuestionWait'>
  }
}

/** Mount through Gateway rather than calling or extending the native userQuestions namespace. */
export const mountQuestionWait = async (remote: TypertClientRemote) => {
  const dispose = await remote.$mount(questionWaitRemote)
  return { dispose, attach: (address: QuestionWaitAddress, signal: AbortSignal) => remote.dshfilesQuestionWait.attach(address, signal) }
}
