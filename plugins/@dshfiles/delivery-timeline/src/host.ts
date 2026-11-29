import { Api, DshxPlugin, HostContext } from '@dshfiles/dshx/effect'
import { DshChildProcessSpawner } from '@dshfiles/dshx/effect/child-process-spawner'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { pullRequestApi } from '@dshfiles/pull-requests/api'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { Clock, Effect } from 'effect'
import { deliveryTimelineApi } from './api.js'
import { readGitHub } from './github.js'
import { assembleTimeline } from './model.js'

export const snapshot = Effect.fn('delivery timeline snapshot')(function* (input: { readonly repository: string }) {
  const host = yield* HostContext
  const github = yield* readGitHub(input.repository)
  const linksApi = createHostApiClient(host.ctx, pullRequestApi, '@dshfiles/delivery-timeline')
  const threadApi = createHostApiClient(host.ctx, sessionsApi, '@dshfiles/delivery-timeline')
  const [links, activity] = yield* Effect.all(
    [
      Effect.tryPromise({ try: signal => linksApi.list({ all: true }, { signal }), catch: () => 'links unavailable' }).pipe(Effect.option),
      Effect.tryPromise({ try: signal => threadApi.list({ includeArchived: true, limit: 200 }, { signal }), catch: () => 'activity unavailable' }).pipe(
        Effect.option,
      ),
    ],
    { concurrency: 'unbounded' },
  )
  const now = yield* Clock.currentTimeMillis
  const warnings: string[] = []
  const linkValues = links._tag === 'Some' ? links.value.links : null
  const threadValues = activity._tag === 'Some' ? activity.value.threads : null
  if (linkValues === null) warnings.push('DSH PR links unavailable. Enable Pull requests, or retry; attribution is unknown.')
  if (threadValues === null) warnings.push('DSH activity unavailable. Enable Session controller, or retry; attendance is unknown.')
  if (activity._tag === 'Some' && activity.value.truncated)
    warnings.push('Only the newest 200 DSH threads were returned. Unlisted linked threads have unknown activity.')
  return assembleTimeline({ repository: input.repository, now, ...github, links: linkValues, threads: threadValues, warnings })
})

export default DshxPlugin.make({
  name: 'dshfiles-delivery-timeline',
  inject: ['subprocess'],
  layer: DshChildProcessSpawner.layer,
  apis: [Api.bind(deliveryTimelineApi, { snapshot })],
})
