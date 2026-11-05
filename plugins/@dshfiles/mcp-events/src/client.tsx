import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { AgentActivitySources } from '@dshfiles/agents/agent-activity'
import { defineClient } from '@dshfiles/dshx/client'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { EventsSection } from './events-section.js'
import { AgentEventsPanel, AgentListeningBadge, ListeningChip } from './listening-views.js'

export default defineClient({
  name: '@dshfiles/mcp-events',
  inject: ['slots'],
  setup(ctx, decorate, metadata) {
    ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          registrant: '@dshfiles/mcp-events',
          id: 'dshfiles-mcp-events',
          order: 37,
          label: () => 'MCP events',
        },
        decorate(() => (
          <PluginQueryProvider>
            <EventsSection />
          </PluginQueryProvider>
        )),
      ),
    )

    // Thread header: beside the native background-jobs list (order 20), so a listening thread says so and can stop it.
    const HeaderChip = decorate((props: { readonly sessionId: string }) => (
      <PluginQueryProvider>
        <ListeningChip sessionId={props.sessionId} />
      </PluginQueryProvider>
    ))
    ctx.slots.inject('conversation.session.header.actions', () =>
      ctx.slots.register({ name: 'conversation.session.header.actions', id: 'dshfiles-mcp-events-listening', order: 21 }, HeaderChip),
    )

    // Agents page: which agents listen, and an Events tab to see and stop their standing subscriptions.
    metadata?.plugin?.add(AgentActivitySources, {
      id: 'mcp-events',
      label: 'Events',
      Badge: decorate((props: { readonly handle: string }) => (
        <PluginQueryProvider>
          <AgentListeningBadge handle={props.handle} />
        </PluginQueryProvider>
      )),
      Panel: decorate((props: { readonly handle: string; readonly openThread: (sessionId: string) => void }) => (
        <PluginQueryProvider>
          <AgentEventsPanel handle={props.handle} openThread={props.openThread} />
        </PluginQueryProvider>
      )),
    })
  },
})
