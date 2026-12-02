import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'
import { Api, DshxPlugin, HostContext } from '@dshfiles/dshx/effect'
import { DshChildProcessSpawner } from '@dshfiles/dshx/effect/child-process-spawner'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { PluginStorage } from '@dshfiles/dshx/effect/plugin-storage'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { Git } from '@dshfiles/git-cli'
import { Jj } from '@dshfiles/jj-cli'
import { VcsProviderService } from '@dshfiles/vcs-provider-port/effect'
import { pullRequestApi } from '@dshfiles/pull-requests/api'
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Effect, Layer, Option, PubSub, Schema, Stream } from 'effect'
import { pullRequestViewerApi } from './api.js'
import { AutoLink, type AutoLinkPorts, type ThreadTurnEnd } from './auto-link.js'
import { BranchPullRequests } from './branch.js'
import { PullRequestCheckout } from './checkout.js'
import { CheckoutPortsLive } from './checkout-ports.js'
import { Gh, GhFailed } from './gh.js'
import { PullRequestReads } from './reads.js'
import { viewerSettings, type ViewerSettingsValue } from './settings.js'

const ViewerSettings = Settings.Tag<ViewerSettingsValue>(viewerSettings.namespace)

const platform = Layer.mergeAll(DshChildProcessSpawner.layer, NodeFileSystem.layer, NodePath.layer)
const reads = Layer.mergeAll(PullRequestReads.layer, BranchPullRequests.layer).pipe(
  Layer.provideMerge(Layer.mergeAll(Gh.layer, Jj.layer, Git.layer)),
  Layer.provideMerge(platform),
)
/** Start thread: workspaces through the version-control provider claiming the project, threads through the session controller. */
const checkout = PullRequestCheckout.layer.pipe(
  Layer.provideMerge(CheckoutPortsLive),
  Layer.provideMerge(Layer.mergeAll(reads, VcsProviderService.layer.pipe(Layer.provideMerge(HostApis.layer)))),
)

const rememberedSchema = Schema.Array(Schema.String)
const decodeRemembered = Schema.decodeUnknownOption(rememberedSchema)
const MAX_REMEMBERED = 50

/** The auto-link worker: turn ends from the Host's session feed, links through `@dshfiles/pull-requests`. */
const autoLinkWorker = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* HostContext
    const settings = yield* ViewerSettings
    const apis = yield* HostApis
    const storage = yield* PluginStorage
    const branches = yield* BranchPullRequests
    const pubsub = yield* Effect.acquireRelease(PubSub.unbounded<ThreadTurnEnd>(), PubSub.shutdown)
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        host.ctx.on('session/event', (session, event) => {
          if (event.type !== 'turn/end') return
          const turn = AutoLink.turnEndOf({ sessionId: String(session.id), header: session.header, event })
          if (turn !== null) PubSub.publishUnsafe(pubsub, turn)
        }),
      ),
      dispose => Effect.sync(dispose),
    )
    const pullRequests = apis.client(pullRequestApi)
    const key = (sessionId: string) => `auto-linked/${sessionId}`
    const ports: AutoLinkPorts = {
      // Without the pull-requests plugin there is nowhere to keep a link: the worker stays idle.
      enabled: Effect.zipWith(
        Effect.map(settings.get, value => value.autoLinkBranchPullRequests),
        apis.isServed(pullRequestApi),
        (on, served) => on && served,
      ),
      branchPullRequest: cwd => Effect.map(branches.find(cwd), found => found.pullRequest?.url ?? null),
      linked: sessionId => Effect.map(pullRequests.list({ sessionId }), output => output.links.map(link => link.url)),
      link: input => Effect.asVoid(pullRequests.link(input)),
      remembered: sessionId =>
        Effect.map(storage.get(key(sessionId)), entry =>
          Option.match(entry, { onNone: () => [], onSome: stored => Option.getOrElse(decodeRemembered(stored.value), () => []) }),
        ),
      remember: (sessionId, urls) => Effect.asVoid(storage.set(key(sessionId), urls.slice(-MAX_REMEMBERED))),
    }
    yield* DshxPlugin.worker(AutoLink.worker({ ports, turns: Stream.fromSubscription(yield* PubSub.subscribe(pubsub)) }))
  }),
).pipe(Layer.provideMerge(checkout), Layer.provideMerge(Layer.mergeAll(HostApis.layer, PluginStorage.layer, Settings.layer(viewerSettings))))

export default DshxPlugin.make({
  name: '@dshfiles/pull-request-viewer',
  settings: [viewerSettings],
  inject: ['storageDomain', 'subprocess', 'workspaceRegistry'],
  layer: autoLinkWorker,
  apis: [
    Api.bind(pullRequestViewerApi, {
      inbox: input => PullRequestReads.use(read => read.inbox(input)),
      stats: input => PullRequestReads.use(read => read.stats(input.urls)),
      detail: input => PullRequestReads.use(read => read.detail(input)),
      files: input => PullRequestReads.use(read => read.files(input)),
      branch: (input, call) => {
        const cwd = input.cwd ?? (call.caller.kind === 'agent' ? call.caller.cwd : undefined)
        return cwd === undefined || cwd.length === 0
          ? Effect.fail(new GhFailed({ operation: 'branch', reason: 'not-found', detail: 'no folder given; pass cwd' }))
          : BranchPullRequests.use(branches => branches.find(cwd))
      },
      checkoutTargets: input => PullRequestCheckout.use(checkout => checkout.targets(input.url)),
      startThread: input => PullRequestCheckout.use(checkout => checkout.start(input)),
    }),
  ],
})
