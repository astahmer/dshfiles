import { useApi } from '@dshfiles/dshx/client'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@dshfiles/plugin-ui/components/ui/alert-dialog'
import { Badge } from '@dshfiles/plugin-ui/components/ui/badge'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import { Schema } from 'effect'
import { type EventsStatus, mcpEventsApi, type RouteView, statusSchema } from './events-api.js'
import { NewSubscription } from './new-subscription.js'

const statusKey = ['mcp-events', 'status'] as const
const threadsKey = ['mcp-events', 'threads'] as const

const ReceiverSummary = (props: { readonly status: EventsStatus }): JSX.Element => {
  const { listen } = props.status
  const local = listen.boundPort === null ? null : `http://${listen.host.includes(':') ? `[${listen.host}]` : listen.host}:${String(listen.boundPort)}`
  return (
    <div className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-2 dshx:rounded-xl dshx:border dshx:border-border dshx:p-4">
      <div className="dshx:flex dshx:items-center dshx:gap-2">
        <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">Webhook receiver</h3>
        <Badge variant={listen.state === 'listening' ? 'secondary' : 'destructive'}>{listen.state}</Badge>
      </div>
      {local === null ? null : (
        <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">
          Listening on <code>{local}</code>. Settings › Public access publishes its <code>/hooks/…</code> routes; nothing else is served.
        </p>
      )}
      {listen.message === null ? null : (
        <p role="alert" className="dshx:m-0 dshx:text-xs dshx:text-destructive">
          {listen.message}
        </p>
      )}
      <p role="status" className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">
        {props.status.publicUrlProblem ??
          `Public URL: ${props.status.publicUrl} (${props.status.publicUrlSource === 'manual' ? 'set here' : 'from Settings › Public access'})`}
      </p>
      {props.status.publicUrlProblem === null && props.status.publicUrlNote !== null ? (
        <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">{props.status.publicUrlNote}</p>
      ) : null}
      {props.status.pendingEvents === 0 ? null : (
        <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">{`${String(props.status.pendingEvents)} event(s) waiting to reach their thread.`}</p>
      )}
    </div>
  )
}

const RemoveRoute = (props: { readonly route: RouteView; readonly onRemoved: () => void }): JSX.Element => {
  const api = useApi(mcpEventsApi)
  const remove = useMutation({ mutationFn: async () => api.remove({ routeId: props.route.id, confirm: true }), onSuccess: props.onRemoved })
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={remove.isPending} aria-label={`Remove ${props.route.label}`}>
          Remove
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="dshx-root" size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{`Remove “${props.route.label}”?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {props.route.mcp?.mode === 'push'
              ? 'DSH closes the stream, which ends the subscription on the server. Events already received still reach their thread.'
              : props.route.kind === 'mcp-events'
                ? 'DSH unsubscribes on the server; its URL then answers 410 Gone. Events already received still reach their thread.'
                : 'Its URL answers 410 Gone from now on, so the sender stops.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** Where a route's events go, in words. */
const receiverText = (route: RouteView, titleOf: (sessionId: string) => string): string => {
  if (route.owner.kind === 'thread') return titleOf(route.owner.sessionId)
  return route.owner.routing === 'inbox' ? `@${route.owner.handle} inbox` : `@${route.owner.handle}, one thread per ${route.owner.keyPath ?? 'key'}`
}

const untilText = (route: RouteView): string | null => {
  const parts = [
    route.maxEvents === null ? null : `stops after ${String(route.maxEvents)} event(s)`,
    route.expiresAt === null ? null : `ends ${new Date(route.expiresAt).toLocaleString()}`,
  ].filter(part => part !== null)
  return parts.length === 0 ? null : parts.join(', ')
}

const RouteRow = (props: { readonly route: RouteView; readonly titleOf: (sessionId: string) => string; readonly onRemoved: () => void }): JSX.Element => {
  const { route } = props
  const what = route.mcp === null ? 'Webhook (moved to Automations)' : `${route.mcp.serverId} · ${route.mcp.name}`
  const until = untilText(route)
  return (
    <li className="dshx:flex dshx:min-w-0 dshx:items-start dshx:justify-between dshx:gap-3 dshx:py-2">
      <div className="dshx:min-w-0">
        <div className="dshx:flex dshx:min-w-0 dshx:items-center dshx:gap-2">
          <span className="dshx:truncate dshx:text-sm dshx:font-medium">{route.label}</span>
          <Badge variant={route.status === 'failed' ? 'destructive' : 'secondary'}>{route.status}</Badge>
          {route.mcp === null ? null : <Badge variant="outline">{route.mcp.mode}</Badge>}
        </div>
        <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">{`${what} → ${receiverText(route, props.titleOf)} · ${String(route.received)} received`}</p>
        {until === null ? null : <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">{until}</p>}
        {route.mcp !== null && !route.mcp.onCurrentPublicUrl ? (
          <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">Moves to the current public URL at the next refresh (within a minute).</p>
        ) : null}
        {route.lastError === null ? null : <p className="dshx:m-0 dshx:text-xs dshx:text-destructive">{route.lastError}</p>}
      </div>
      <RemoveRoute route={route} onRemoved={props.onRemoved} />
    </li>
  )
}

const StartFreshInbox = (props: { readonly handle: string; readonly onDone: () => void }): JSX.Element => {
  const api = useApi(mcpEventsApi)
  const rollover = useMutation({ mutationFn: async () => api.rollover({ agent: props.handle, confirm: true }), onSuccess: props.onDone })
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={rollover.isPending} aria-label={`Start a fresh inbox for @${props.handle}`}>
          Fresh inbox
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="dshx-root" size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{`Start a fresh inbox for @${props.handle}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            The next event opens a new inbox thread, told where the current one is. The current thread stays as it is; nothing is deleted.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => rollover.mutate()}>Start fresh</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

const AgentInboxList = (props: {
  readonly status: EventsStatus
  readonly titleOf: (sessionId: string) => string
  readonly onChanged: () => void
}): JSX.Element | null => {
  if (props.status.agents.length === 0) return null
  return (
    <section aria-label="Agent inboxes" className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-1">
      <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">Agent inboxes</h3>
      <ul className="dshx:m-0 dshx:flex dshx:list-none dshx:flex-col dshx:divide-y dshx:divide-border dshx:p-0">
        {props.status.agents.map(agent => (
          <li key={agent.handle} className="dshx:flex dshx:min-w-0 dshx:items-start dshx:justify-between dshx:gap-3 dshx:py-2">
            <div className="dshx:min-w-0">
              <span className="dshx:text-sm dshx:font-medium">{`@${agent.handle}`}</span>
              <p className="dshx:m-0 dshx:truncate dshx:text-xs dshx:text-muted-foreground">
                {`${agent.inbox === null ? 'Inbox opens at the next event' : `Inbox: ${props.titleOf(agent.inbox)}`}${
                  agent.keyedThreads.length === 0 ? '' : ` · ${String(agent.keyedThreads.length)} per-key thread(s)`
                }${agent.previousInboxes.length === 0 ? '' : ` · ${String(agent.previousInboxes.length)} older inbox(es)`}`}
              </p>
            </div>
            {agent.inbox === null ? null : <StartFreshInbox handle={agent.handle} onDone={props.onChanged} />}
          </li>
        ))}
      </ul>
    </section>
  )
}

export const EventsSection = (): JSX.Element => {
  const api = useApi(mcpEventsApi)
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: statusKey,
    retry: false,
    refetchInterval: 10_000,
    queryFn: async ({ signal }) => Schema.decodeUnknownSync(statusSchema)(await api.status({}, { signal })),
  })
  // Agent threads appear as events arrive: refresh their titles with the status.
  const threads = useQuery({ queryKey: threadsKey, retry: false, refetchInterval: 10_000, queryFn: async ({ signal }) => api.threads({}, { signal }) })
  const titles = new Map((threads.data?.threads ?? []).map(thread => [thread.sessionId, thread.title]))
  const titleOf = (sessionId: string): string => titles.get(sessionId) ?? `thread ${sessionId}`
  const refresh = () => void queryClient.invalidateQueries({ queryKey: statusKey })
  return (
    <section className="dshx-root dshx:@container dshx:flex dshx:min-w-0 dshx:max-w-2xl dshx:flex-col dshx:gap-4">
      <h2 className="dshx:m-0 dshx:text-lg dshx:font-semibold">MCP events</h2>
      <p className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">
        Wake agents and threads when an MCP server reports an event. An agent&apos;s standing subscriptions reach its inbox thread (or one thread per key, such
        as a chat channel); a thread can subscribe until a matter is settled. Push delivery needs no public URL; webhook delivery uses Settings › Public access.
        Webhooks from other senders (a Grok routine, CI, GitHub) are set up in Work › Automations.
      </p>
      {query.isPending ? (
        <p role="status" className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">
          Loading…
        </p>
      ) : null}
      {query.isError ? (
        <div role="alert" className="dshx:flex dshx:flex-col dshx:items-start dshx:gap-2 dshx:text-sm dshx:text-muted-foreground">
          <p className="dshx:m-0">The MCP events Host plugin is not running. Restart DSH after installing it, then retry.</p>
          <Button type="button" size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}
      {query.data === undefined ? null : (
        <>
          <NewSubscription status={query.data} onCreated={refresh} />
          <section aria-label="Event routes" className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-1">
            <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">Subscriptions</h3>
            {query.data.routes.length === 0 ? (
              <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">None yet.</p>
            ) : (
              <ul className="dshx:m-0 dshx:flex dshx:list-none dshx:flex-col dshx:divide-y dshx:divide-border dshx:p-0">
                {query.data.routes.map(route => (
                  <RouteRow key={route.id} route={route} titleOf={titleOf} onRemoved={refresh} />
                ))}
              </ul>
            )}
          </section>
          <AgentInboxList status={query.data} titleOf={titleOf} onChanged={refresh} />
          <ReceiverSummary status={query.data} />
        </>
      )}
    </section>
  )
}
