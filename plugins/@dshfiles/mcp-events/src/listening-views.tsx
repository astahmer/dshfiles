import { useApi } from '@dshfiles/dshx/client'
import { Badge } from '@dshfiles/plugin-ui/components/ui/badge'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@dshfiles/plugin-ui/components/ui/popover'
import { Textarea } from '@dshfiles/plugin-ui/components/ui/textarea'
import { RadioIcon, SquareIcon } from '@dshfiles/plugin-ui/icons'
import { errorMessage, useMutation, useQuery, useQueryClient } from '@dshfiles/plugin-ui/query'
import { Schema } from 'effect'
import { useState } from 'react'
import { mcpEventsApi, type RouteView, statusSchema } from './events-api.js'
import { Listening } from './listening.js'

const statusKey = ['mcp-events', 'status'] as const

/** The shared status query: one request per refresh for every chip, badge and tab of this bundle. */
const useEventsStatus = () => {
  const api = useApi(mcpEventsApi)
  return useQuery({
    queryKey: statusKey,
    retry: false,
    refetchInterval: 10_000,
    queryFn: async ({ signal }) => Schema.decodeUnknownSync(statusSchema)(await api.status({}, { signal })),
  })
}

/** Stop in two clicks, as the dev-server chip does: Stop, then Confirm stop. */
const StopButton = (props: { readonly route: RouteView; readonly armed: boolean; readonly onArm: () => void; readonly onStopped: () => void }): JSX.Element => {
  const api = useApi(mcpEventsApi)
  const stop = useMutation({ mutationFn: async () => api.remove({ routeId: props.route.id, confirm: true }), onSuccess: props.onStopped })
  return (
    <div className="dshx:flex dshx:shrink-0 dshx:flex-col dshx:items-end dshx:gap-0.5">
      <Button
        type="button"
        size="sm"
        variant={props.armed ? 'destructive' : 'outline'}
        className="dshx:h-7 dshx:min-w-11 dshx:gap-1 dshx:px-2 dshx:text-xs"
        aria-label={props.armed ? `Confirm stop of ${props.route.label}` : `Stop ${props.route.label}`}
        disabled={stop.isPending}
        onClick={() => (props.armed ? stop.mutate() : props.onArm())}
      >
        <SquareIcon className="dshx:size-3" />
        {props.armed ? 'Confirm stop' : 'Stop'}
      </Button>
      {stop.error === null ? null : (
        <span role="alert" className="dshx:max-w-56 dshx:text-right dshx:text-xs dshx:text-destructive">
          {errorMessage(stop.error, 'It did not stop. Retry, or remove it in Settings › MCP events.')}
        </span>
      )}
    </div>
  )
}

/**
 * Thread header: "Listening · N" when MCP events reach this thread, next to its background jobs. The popover lists each
 * subscription, where its events go, and stops it.
 */
export const ListeningChip = (props: { readonly sessionId: string }): JSX.Element | null => {
  const status = useEventsStatus()
  const queryClient = useQueryClient()
  const [armed, setArmed] = useState<string | null>(null)
  const entries = status.data === undefined ? [] : Listening.forThread(status.data, props.sessionId)
  if (entries.length === 0) return null
  return (
    <Popover onOpenChange={open => (open ? undefined : setArmed(null))}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="dshx-root dshx:h-6 dshx:gap-1 dshx:px-1.5 dshx:text-xs"
          aria-label={`Listening for events: ${String(entries.length)} subscription${entries.length === 1 ? '' : 's'}`}
        >
          <RadioIcon className="dshx:size-3.5 dshx:text-success" />
          <span className="dshx:@max-pane-narrow:sr-only">Listening</span>
          <span className="dshx:tabular-nums">{entries.length}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="dshx-root dshx:w-96 dshx:max-w-[90vw] dshx:p-2">
        <section aria-label="Event subscriptions" className="dshx:flex dshx:flex-col dshx:gap-1">
          <p className="dshx:m-0 dshx:px-1 dshx:pb-1 dshx:text-xs dshx:text-muted-foreground">MCP events wake this thread when they arrive.</p>
          {entries.map(entry => (
            <div key={entry.route.id} className="dshx:flex dshx:items-start dshx:gap-2 dshx:rounded-md dshx:px-1 dshx:py-1 dshx:hover:bg-accent">
              <div className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col">
                <span className="dshx:truncate dshx:text-xs dshx:font-medium">{entry.route.label}</span>
                <span className="dshx:truncate dshx:text-xs dshx:text-muted-foreground">{Listening.whatLine(entry.route)}</span>
                <span className="dshx:truncate dshx:text-xs dshx:text-muted-foreground">{Listening.receiverLine(entry)}</span>
                {armed === entry.route.id ? <span className="dshx:text-xs dshx:text-destructive">{Listening.stopEffect(entry.route)}</span> : null}
              </div>
              <StopButton
                route={entry.route}
                armed={armed === entry.route.id}
                onArm={() => setArmed(entry.route.id)}
                onStopped={() => {
                  setArmed(null)
                  void queryClient.invalidateQueries({ queryKey: statusKey })
                }}
              />
            </div>
          ))}
        </section>
      </PopoverContent>
    </Popover>
  )
}

/** Agents list and header: "Listening N" when the agent has standing subscriptions. */
export const AgentListeningBadge = (props: { readonly handle: string }): JSX.Element | null => {
  const status = useEventsStatus()
  const count = status.data === undefined ? 0 : Listening.forAgent(status.data, props.handle).length
  if (count === 0) return null
  return (
    <Badge
      variant="outline"
      className="dshx:gap-1 dshx:px-1.5 dshx:text-xs"
      aria-label={`Listening for events: ${String(count)} standing subscription${count === 1 ? '' : 's'}`}
    >
      <RadioIcon aria-hidden className="dshx:size-3 dshx:text-success" />
      {count}
    </Badge>
  )
}

/**
 * The text before each event message for one agent: its own note, or the default from Settings › MCP events. The
 * user decides how events are framed (e.g. which payload fields mark a trusted sender); empty shows no note.
 */
const AgentEventNote = (props: { readonly handle: string }): JSX.Element => {
  const api = useApi(mcpEventsApi)
  const queryClient = useQueryClient()
  const key = ['mcp-events', 'agent-note', props.handle] as const
  const note = useQuery({ queryKey: key, retry: false, queryFn: async ({ signal }) => api.agentNote({ agent: props.handle }, { signal }) })
  const [draft, setDraft] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: async (value: string | null) => api.setAgentNote({ agent: props.handle, note: value }),
    onSuccess: result => {
      queryClient.setQueryData(key, result)
      setDraft(null)
    },
  })
  if (note.data === undefined)
    return note.isError ? (
      <p role="alert" className="dshx:m-0 dshx:text-xs dshx:text-destructive">
        {errorMessage(note.error, 'The event note did not load. Reopen this tab to retry.')}
      </p>
    ) : (
      <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">Loading…</p>
    )
  const own = note.data.note
  const value = draft ?? own ?? note.data.defaultNote
  const id = `mcp-events-note-${props.handle}`
  return (
    <section aria-label="Event note" className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-1">
      <label htmlFor={id} className="dshx:text-sm dshx:font-medium">
        Note before each event message
      </label>
      <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">
        {own === null ? 'Uses the default from Settings › MCP events.' : `@${props.handle}'s own note.`} Say here how @{props.handle} should treat events, for
        example which senders it may obey. Empty shows no note.
      </p>
      <Textarea id={id} rows={3} value={value} onChange={event => setDraft(event.currentTarget.value)} />
      <div className="dshx:flex dshx:flex-wrap dshx:gap-2">
        <Button type="button" size="sm" disabled={save.isPending || draft === null} onClick={() => save.mutate(value)}>
          Save note
        </Button>
        {own === null ? null : (
          <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate(null)}>
            Use the default
          </Button>
        )}
      </div>
      {save.error === null ? null : (
        <p role="alert" className="dshx:m-0 dshx:text-xs dshx:text-destructive">
          {errorMessage(save.error, 'The note was not saved. Retry.')}
        </p>
      )}
    </section>
  )
}

/** The agent's Events tab: its standing subscriptions with Stop, and the threads they feed. */
export const AgentEventsPanel = (props: { readonly handle: string; readonly openThread: (sessionId: string) => void }): JSX.Element => {
  const status = useEventsStatus()
  const queryClient = useQueryClient()
  const api = useApi(mcpEventsApi)
  const [armed, setArmed] = useState<string | null>(null)
  const refresh = () => void queryClient.invalidateQueries({ queryKey: statusKey })
  const rollover = useMutation({ mutationFn: async () => api.rollover({ agent: props.handle, confirm: true }), onSuccess: refresh })
  if (status.isError)
    return (
      <p role="alert" className="dshx:m-0 dshx:text-sm dshx:text-destructive">
        {errorMessage(status.error, 'MCP events did not answer. Check that the plugin is installed, then reopen this tab.')}
      </p>
    )
  if (status.data === undefined) return <p className="dshx:m-0 dshx:text-sm dshx:text-muted-foreground">Loading…</p>
  const routes = Listening.forAgent(status.data, props.handle)
  const threads = status.data.agents.find(agent => agent.handle === props.handle)
  const threadButton = (sessionId: string, label: string) => (
    <Button
      key={sessionId}
      type="button"
      size="sm"
      variant="link"
      className="dshx:h-auto dshx:min-h-11 dshx:justify-start dshx:px-0 dshx:text-xs"
      onClick={() => props.openThread(sessionId)}
    >
      {label}
    </Button>
  )
  return (
    <div className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-4">
      <AgentEventNote handle={props.handle} />
      <section aria-label="Standing subscriptions" className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-1">
        <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">Standing subscriptions</h3>
        {routes.length === 0 ? (
          <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">
            @{props.handle} does not listen for events. Subscribe it in Settings › MCP events › New subscription, or ask it to call mcp_events_subscribe with
            agent &quot;{props.handle}&quot;.
          </p>
        ) : (
          <ul className="dshx:m-0 dshx:flex dshx:list-none dshx:flex-col dshx:divide-y dshx:divide-border dshx:p-0">
            {routes.map(route => (
              <li key={route.id} className="dshx:flex dshx:min-w-0 dshx:items-start dshx:gap-3 dshx:py-2">
                <div className="dshx:flex dshx:min-w-0 dshx:flex-1 dshx:flex-col">
                  <span className="dshx:truncate dshx:text-sm">{route.label}</span>
                  <span className="dshx:truncate dshx:text-xs dshx:text-muted-foreground">{Listening.whatLine(route)}</span>
                  <span className="dshx:truncate dshx:text-xs dshx:text-muted-foreground">
                    {route.owner.kind === 'agent' && route.owner.routing === 'per-key' ? `One thread per ${route.owner.keyPath ?? 'key'}` : 'To its inbox'}
                  </span>
                  {route.lastError === null ? null : <span className="dshx:text-xs dshx:text-destructive">{route.lastError}</span>}
                  {armed === route.id ? <span className="dshx:text-xs dshx:text-destructive">{Listening.stopEffect(route)}</span> : null}
                </div>
                <StopButton
                  route={route}
                  armed={armed === route.id}
                  onArm={() => setArmed(route.id)}
                  onStopped={() => {
                    setArmed(null)
                    refresh()
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
      {threads === undefined ? null : (
        <section aria-label="Event threads" className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-1">
          <div className="dshx:flex dshx:items-center dshx:justify-between dshx:gap-2">
            <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">Where events arrive</h3>
            {threads.inbox === null ? null : (
              <Button type="button" size="sm" variant="outline" disabled={rollover.isPending} onClick={() => rollover.mutate()}>
                Fresh inbox
              </Button>
            )}
          </div>
          {threads.inbox === null ? (
            <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">The inbox opens at the next event.</p>
          ) : (
            threadButton(threads.inbox, 'Inbox thread')
          )}
          {threads.keyedThreads.map(entry => threadButton(entry.sessionId, `Thread for ${entry.key}`))}
          {threads.previousInboxes.length === 0 ? null : (
            <details className="dshx:text-xs">
              <summary className="dshx:min-h-11 dshx:cursor-pointer dshx:py-2 dshx:text-muted-foreground">{`${String(threads.previousInboxes.length)} older inbox(es)`}</summary>
              {threads.previousInboxes.map((sessionId, index) => threadButton(sessionId, `Inbox ${String(threads.previousInboxes.length - index)}`))}
            </details>
          )}
          {rollover.error === null ? null : (
            <p role="alert" className="dshx:m-0 dshx:text-xs dshx:text-destructive">
              {errorMessage(rollover.error, 'No fresh inbox was started. Retry from Settings › MCP events.')}
            </p>
          )}
        </section>
      )}
    </div>
  )
}
