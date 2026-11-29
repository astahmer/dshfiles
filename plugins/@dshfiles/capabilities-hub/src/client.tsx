import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-host-plugin-inventory/remote'
import { defineClient } from '@dshfiles/dshx/client'
import { LayoutGridIcon, StoreIcon } from '@dshfiles/plugin-ui/icons'
import { PluginQueryProvider } from '@dshfiles/plugin-ui/query'
import { DestinationSections } from '@dshfiles/thread-sidebar/destinations'
import { CapabilitiesHubPanel } from './hub-panel.js'
import { createPluginMarketPanel, MARKET_SECTION_ID } from './plugin-market-page.js'

const PANEL_ID = 'dshfiles-capabilities-hub'
const MARKET_PANEL_ID = 'dshfiles-plugin-market'
/** DSH core's Plugins page: where a plugin is added to the profile. */
const PLUGINS_PANEL_ID = 'plugins'

const PanelGlyph = (props: { readonly size?: number }): JSX.Element => <LayoutGridIcon aria-hidden size={props.size ?? 18} strokeWidth={1.6} />

export default defineClient({
  name: '@dshfiles/capabilities-hub',
  inject: ['slots', 'layout', 'remote', 'remote.pluginInventory'],
  setup(ctx, decorate, metadata) {
    // Settings lists the hub after the managers it opens, never as its first row; without the rail it stays a plain
    // sidebar page.
    metadata?.plugin?.add(DestinationSections, {
      panelId: PANEL_ID,
      destination: 'settings',
      label: 'Capabilities hub',
      description: 'Skills, MCP servers and plugins in one place.',
      order: 6,
    })

    // The slot ledger erases the brand; an id is a MainPanelId exactly when `main` registers it.
    const isMainPanelId = (panelId: string): panelId is MainPanelId => ctx.slots.entriesOfSlot('main').some(entry => entry.options.key === panelId)
    const openPanel = (panelId: string): void => {
      if (isMainPanelId(panelId)) ctx.layout.selectPanel(panelId)
    }
    const countPlugins = async () => {
      const result = await ctx.remote.pluginInventory.list()
      if (!result.ok) throw new Error(result.error.message)
      // Loader rows, not packages: called parts until settings-shell publishes its package count (see PluginCount).
      return { total: result.value.entries.length, enabled: result.value.entries.filter(entry => entry.enabled).length, unit: 'parts' as const }
    }

    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 7, label: () => 'Capabilities hub' }, PanelGlyph),
    )

    metadata?.plugin?.add(DestinationSections, {
      panelId: MARKET_PANEL_ID,
      destination: 'settings',
      label: 'Plugin market',
      description: 'Community plugins and themes.',
      order: 5,
    })
    const MarketGlyph = (props: { readonly size?: number }): JSX.Element => <StoreIcon aria-hidden size={props.size ?? 18} strokeWidth={1.6} />
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: MARKET_PANEL_ID, order: 8, label: () => 'Plugin market' }, MarketGlyph),
    )
    // Reads the section ledger only: settings-shell stays the one `settings.section` declarer.
    const PluginMarketPanel = createPluginMarketPanel({
      subscribe: listener => ctx.slots.subscribe('settings.section', listener),
      installed: () => ctx.slots.entriesOfSlot('settings.section').some(entry => entry.options.id === MARKET_SECTION_ID),
      ...(isMainPanelId(PLUGINS_PANEL_ID) ? { openPlugins: () => openPanel(PLUGINS_PANEL_ID) } : undefined),
    })
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: MARKET_PANEL_ID }, decorate(PluginMarketPanel)))
    ctx.slots.inject('main', () =>
      ctx.slots.register(
        { name: 'main', key: PANEL_ID },
        decorate(() => (
          <PluginQueryProvider>
            <CapabilitiesHubPanel countPlugins={countPlugins} hasPanel={isMainPanelId} openPanel={openPanel} />
          </PluginQueryProvider>
        )),
      ),
    )
  },
})
