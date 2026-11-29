import { useApi } from '@dshfiles/dshx/client'
import { revalidateLogic, useAppForm, useStore } from '@dshfiles/plugin-ui/form'
import { errorMessage, useMutation, useQuery } from '@dshfiles/plugin-ui/query'
import { type EventsStatus, mcpEventsApi } from './events-api.js'
import { type ReceiverKind, type SubscriptionForm, subscriptionFormDefaults, subscriptionFormSchema, toSubscribeInput } from './subscription-form.js'

const RECEIVERS: ReadonlyArray<{ readonly value: ReceiverKind; readonly label: string }> = [
  { value: 'agent-inbox', label: "An agent's inbox thread" },
  { value: 'agent-per-key', label: 'One agent thread per key (e.g. per channel)' },
  { value: 'thread', label: 'One existing thread' },
]

/**
 * Subscribe from Settings, the same contract as the mcp_events_subscribe tool: pick a server and one of its events,
 * then who receives them. The catalog says whether the event arrives by push or webhook.
 */
export const NewSubscription = (props: { readonly status: EventsStatus; readonly onCreated: () => void }): JSX.Element => {
  const api = useApi(mcpEventsApi)
  // Agents and threads change elsewhere (Agents panel, new chats): read them fresh whenever the form appears.
  const agents = useQuery({
    queryKey: ['mcp-events', 'agents'],
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => api.agentChoices({}, { signal }),
  })
  const threads = useQuery({
    queryKey: ['mcp-events', 'threads'],
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async ({ signal }) => api.threads({}, { signal }),
  })
  const create = useMutation({
    mutationFn: async (form: SubscriptionForm) => api.subscribe(toSubscribeInput(form)),
    onSuccess: () => props.onCreated(),
  })
  const form = useAppForm({
    defaultValues: subscriptionFormDefaults,
    validationLogic: revalidateLogic(),
    validators: { onDynamic: subscriptionFormSchema },
    onSubmit: async ({ value, formApi }) => {
      await create.mutateAsync(value)
      formApi.reset()
    },
  })
  const serverId = useStore(form.store, state => state.values.serverId)
  const receiver = useStore(form.store, state => state.values.receiver)
  const catalog = useQuery({
    queryKey: ['mcp-events', 'catalog', serverId],
    enabled: serverId !== '',
    retry: false,
    queryFn: async ({ signal }) => api.catalog({ serverId }, { signal }),
  })
  if (props.status.servers.length === 0)
    return (
      <section
        aria-label="New subscription"
        className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-2 dshx:rounded-xl dshx:border dshx:border-border dshx:p-4"
      >
        <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">New subscription</h3>
        <p className="dshx:m-0 dshx:text-xs dshx:text-muted-foreground">
          Add an MCP server that offers events under servers in the settings below (id, URL, optional secret:ALIAS token), then subscribe here.
        </p>
      </section>
    )
  return (
    <section aria-label="New subscription" className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-3 dshx:rounded-xl dshx:border dshx:border-border dshx:p-4">
      <div>
        <h3 className="dshx:m-0 dshx:text-sm dshx:font-medium">New subscription</h3>
        <p className="dshx:m-0 dshx:mt-1 dshx:text-xs dshx:text-muted-foreground">
          An agent subscription is standing: its events wake the agent&apos;s inbox, or one agent thread per key. A thread subscription can stop after a number
          of events.
        </p>
      </div>
      <form
        className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-3"
        onSubmit={event => {
          event.preventDefault()
          void form.handleSubmit()
        }}
      >
        <form.AppField name="serverId">
          {field => (
            <field.SelectField
              label="Server"
              options={props.status.servers.map(server => ({ value: server.id, label: server.id }))}
              placeholder="Choose a server"
              required
            />
          )}
        </form.AppField>
        <form.AppField name="name">
          {field => (
            <field.SelectField
              label="Event"
              description={catalog.isError ? errorMessage(catalog.error, 'The server did not list its events; check its URL and token.') : undefined}
              options={(catalog.data?.events ?? []).map(entry => ({
                value: entry.name,
                label: entry.willUse === null ? `${entry.name} (cannot be received)` : `${entry.name} · ${entry.willUse}`,
                disabled: entry.willUse === null,
              }))}
              placeholder={serverId === '' ? 'Choose a server first' : catalog.isPending ? 'Loading events…' : 'Choose an event'}
              required
            />
          )}
        </form.AppField>
        <form.AppField name="argumentsJson">
          {field => <field.TextAreaField label="Arguments (JSON, optional)" monospace placeholder='{"channel": "general"}' rows={2} />}
        </form.AppField>
        <form.AppField name="receiver">{field => <field.SelectField label="Deliver to" options={RECEIVERS} required />}</form.AppField>
        {receiver === 'thread' ? (
          <form.AppField name="sessionId">
            {field => (
              <field.SelectField
                label="Thread"
                options={(threads.data?.threads ?? []).map(thread => ({ value: thread.sessionId, label: thread.title }))}
                placeholder={threads.isPending ? 'Loading threads…' : 'Choose a thread'}
                required
              />
            )}
          </form.AppField>
        ) : (
          <form.AppField name="agent">
            {field => (
              <field.SelectField
                label="Agent"
                description={agents.data?.agents.length === 0 ? 'No agents yet: create one in Agents first.' : undefined}
                options={(agents.data?.agents ?? []).map(agent => ({
                  value: agent.handle,
                  label: `@${agent.handle} · ${agent.name}`,
                  disabled: !agent.enabled,
                }))}
                placeholder={agents.isPending ? 'Loading agents…' : 'Choose an agent'}
                required
              />
            )}
          </form.AppField>
        )}
        {receiver === 'agent-per-key' ? (
          <form.AppField name="keyPath">
            {field => (
              <field.TextField
                label="Key in the event data (JSON Pointer)"
                monospace
                placeholder="/channel/id"
                required
                description="Events with the same value share a thread; events without it go to the inbox."
              />
            )}
          </form.AppField>
        ) : null}
        <form.AppField name="maxEvents">
          {field => <field.TextField label="Stop after this many events (optional)" placeholder="e.g. 1" type="number" />}
        </form.AppField>
        <div>
          <form.AppForm>
            <form.SubmitButton>Subscribe</form.SubmitButton>
          </form.AppForm>
        </div>
        {create.error === null ? null : (
          <p role="alert" className="dshx:m-0 dshx:text-sm dshx:text-destructive">
            {errorMessage(create.error, 'The subscription could not be created. Check the server status above, then retry.')}
          </p>
        )}
      </form>
    </section>
  )
}
