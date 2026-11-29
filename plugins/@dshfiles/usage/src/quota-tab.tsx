import { AccountQuotaViews, USAGE_QUOTA_VIEWS, type UsageQuotaView } from '@dshfiles/ai-accounts/quota-views'
import { useContract } from '@dshfiles/dshx/client'
import { EmptyState } from '@dshfiles/plugin-ui/components/page'
import { ToggleGroup, ToggleGroupItem } from '@dshfiles/plugin-ui/components/ui/toggle-group'
import { useSyncExternalStore } from 'react'
import { QuotaLocations, type QuotaLocation } from './quota-location.js'

const VIEW_LABELS = { accounts: 'Accounts', history: 'History', forecast: 'Forecast' } satisfies Record<UsageQuotaView, string>

/**
 * Usage › Quota: ai-accounts' quota views (one account, history, forecast) inside the Usage page. They come from
 * `@dshfiles/ai-accounts` through `AccountQuotaViews`; without it the tab says what to install instead of guessing.
 */
const QuotaTab = (props: { readonly panelId?: string | undefined }): JSX.Element => {
  const views = useContract(AccountQuotaViews)
  const location = QuotaLocations.for(props.panelId)
  const current = useSyncExternalStore(location.subscribe, location.get, location.get)
  if (views.status !== 'active')
    return (
      <EmptyState className="dshx:rounded-lg dshx:border dshx:border-border">
        {views.status === 'pending'
          ? 'Loading quota views…'
          : 'Quota comes from the AI accounts plugin, which is not running. Turn it on in Settings › Plugins to see quota here.'}
      </EmptyState>
    )
  const account = QuotaLocations.accountOf(current)
  const View = current.view === 'accounts' ? views.value.Accounts : current.view === 'history' ? views.value.History : views.value.Forecast
  return (
    <div className="dshx:flex dshx:min-w-0 dshx:flex-col dshx:gap-4" data-usage-quota={current.view}>
      {/* Under the page's underline tabs the views switch as a quiet ToggleGroup, never a second segmented track
          (round ten 10b: one level of tabs). */}
      <ToggleGroup
        type="single"
        variant="quiet"
        spacing={1}
        aria-label="Quota views"
        className="dshx:flex-wrap"
        value={current.view}
        onValueChange={value => {
          const view = USAGE_QUOTA_VIEWS.find(candidate => candidate === value)
          if (view !== undefined) location.set({ ...current, view })
        }}
      >
        {USAGE_QUOTA_VIEWS.map(view => (
          <ToggleGroupItem key={view} value={view}>
            {VIEW_LABELS[view]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <View key={`${current.view}:${String(current.visit)}`} {...account} />
    </div>
  )
}

export class UsageQuota {
  static readonly Tab = QuotaTab
  /** Land on a view (and account) of the Quota tab; the caller selects the Usage page and its Quota tab. */
  static readonly go = QuotaLocations.go
  /** Where the Quota tab stands now. */
  static readonly current = (panelId?: string): QuotaLocation => QuotaLocations.for(panelId).get()
}
