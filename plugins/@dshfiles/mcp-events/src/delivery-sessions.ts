import { Api, HostContext } from '@dshfiles/dshx/effect'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { Context, Effect, Layer } from 'effect'

export const PACKAGE_ID = '@dshfiles/mcp-events'

/** The sessions API, called in process as @dshfiles/mcp-events. */
export class EventSessions extends Context.Service<EventSessions, Api.TypedApiClient<(typeof sessionsApi)['methods']>>()('@dshfiles/mcp-events/EventSessions') {
  static readonly layer = Layer.effect(
    EventSessions,
    Effect.gen(function* () {
      const host = yield* HostContext
      return Api.client({ contract: sessionsApi, api: createHostApiClient(host.ctx, sessionsApi, PACKAGE_ID) })
    }),
  )
}
