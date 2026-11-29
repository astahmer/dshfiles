import type { IncomingMessage, ServerResponse } from 'node:http'
import type {} from '@deepseek-ai/dsh-api-workspace-controller'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-workspace'
import { SecretReferenceResolver } from '@dshfiles/credential-port/effect'
import { Api, DshxPlugin, HostContext, hostService, WebRoutes } from '@dshfiles/dshx/effect'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { createHostApiClient } from '@dshfiles/dshx/host'
import { sessionsApi } from '@dshfiles/session-controller/sessions-api'
import { VcsProviderService } from '@dshfiles/vcs-provider-port/effect'
import { Effect, Layer } from 'effect'
import { automationsApi } from './automations-api.js'
import { projectAutomationsSettingsLayer } from './automation-settings.js'
import { AutomationOrigin, AutomationsService } from './automations-service.js'
import { AutomationProjects, AutomationRunner, AutomationSessions } from './automation-runner.js'
import { AutomationStore } from './automation-store.js'
import { runScheduler } from './scheduler.js'
import { projectAutomationsSettings } from './settings.js'
import { handleWebhook, WEBHOOK_PATH, WebhookGuards } from './webhook-route.js'
import { WebhookReplayStore } from './webhook-replay-store.js'
import { PublicWebhooks } from './public-webhooks.js'

const PACKAGE_ID = '@dshfiles/project-automations'

/** jj-integration cuts thread workspaces at `<repository>-threads/<name>`: those are work in progress, not projects. */
const isThreadWorkspace = (path: string): boolean => {
  const parts = path.replace(/\/+$/u, '').split('/')
  const parent = parts.at(-2) ?? ''
  return (parent.length > '-threads'.length && parent.endsWith('-threads')) || /^thread-[0-9a-f]{6}$/u.test(parts.at(-1) ?? '')
}

const SessionsLive = Layer.effect(
  AutomationSessions,
  Effect.map(HostContext, host => Api.client({ contract: sessionsApi, api: createHostApiClient(host.ctx, sessionsApi, PACKAGE_ID) })),
)

const ProjectsLive = Layer.effect(
  AutomationProjects,
  Effect.map(hostService('workspaceRegistry'), registry =>
    AutomationProjects.of({
      list: Effect.sync(() =>
        registry
          .list()
          .filter(workspace => !isThreadWorkspace(workspace.path))
          .map(workspace => ({ projectId: workspace.id, title: workspace.title, path: workspace.path })),
      ),
    }),
  ),
)

/** Where the Host web server answers, so a webhook path becomes a URL the user can copy. */
const OriginLive = Layer.effect(
  AutomationOrigin,
  Effect.gen(function* () {
    const web = yield* hostService('webServer')
    const published = yield* PublicWebhooks
    // The public URL from Settings › Public access when it publishes the webhooks; the web server's own origin otherwise.
    return AutomationOrigin.of({
      origin: Effect.map(published.publicOrigin, publicOrigin => publicOrigin ?? (web.port === undefined ? null : web.getOrigin())),
    })
  }),
).pipe(Layer.provideMerge(PublicWebhooks.layer), Layer.provide(projectAutomationsSettingsLayer))

/** Serve `/automations/webhook/<id>` on the Host web server while the plugin is active. */
const WebhookRouteLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* hostService('webServer')
    const handler = yield* DshxPlugin.callback((request: IncomingMessage, response: ServerResponse) => handleWebhook({ request, response }))
    yield* WebRoutes.register(server, { kind: 'prefix', path: WEBHOOK_PATH, handler })
  }),
)

/** The version-control provider (jj-integration, git-worktrees) that cuts a run's thread a workspace of its own. */
const VcsLive = VcsProviderService.layer.pipe(Layer.provide(HostApis.layer))

const CoreLive = AutomationRunner.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(AutomationStore.layer, WebhookReplayStore.layer, SessionsLive, ProjectsLive, VcsLive)),
)

const AutomationsLive = Layer.mergeAll(AutomationsService.layer, WebhookRouteLive).pipe(
  Layer.provideMerge(Layer.mergeAll(CoreLive, OriginLive, WebhookGuards.layer, SecretReferenceResolver.layer, projectAutomationsSettingsLayer)),
)

export default DshxPlugin.make({
  name: 'dshfiles-project-automations',
  inject: ['workspaceRegistry', 'webServer'],
  layer: AutomationsLive,
  main: runScheduler,
  settings: [projectAutomationsSettings],
  apis: [
    Api.bind(automationsApi, {
      list: () => AutomationsService.use(service => service.list()),
      runs: input => AutomationsService.use(service => service.runs(input)),
      projects: () => AutomationsService.use(service => service.projects),
      save: input => AutomationsService.use(service => service.save(input)),
      setEnabled: input => AutomationsService.use(service => service.setEnabled(input)),
      runNow: input => AutomationsService.use(service => service.runNow(input)),
      delete: input => AutomationsService.use(service => service.remove(input)),
    }),
  ],
})
