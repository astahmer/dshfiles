import { StatusItems, type StatusItemProps } from '@dshfiles/frame-layout/status-strip'
import { defineClient, observeSettings } from '@dshfiles/dshx/client'
import type { JSX } from 'react'
import { AppearanceRead, type AppearanceSnapshot } from './appearance.js'
import { createSeasonalController } from './controller.js'
import { CountdownStatusItem } from './countdown.js'
import { seasonalThemeSettings } from './settings.js'
import './seasonal.css'

/** The Appearance settings namespace (`@dshfiles/ui-styles`), read by name: no package dependency on the theme owner. */
const APPEARANCE_NAMESPACE = 'dshfiles-ui-styles'

export default defineClient({
  name: '@dshfiles/seasonal-theme',
  inject: ['configForms'],
  setup(ctx, _decorate, metadata) {
    const appearance = ctx.configForms.get<NonNullable<AppearanceSnapshot['value']>>(APPEARANCE_NAMESPACE)
    const controller = createSeasonalController({
      root: document.documentElement,
      settings: observeSettings(ctx, seasonalThemeSettings),
      customTheme: AppearanceRead.customThemeSource({
        getSnapshot: () => appearance.getSnapshot(),
        subscribe: listener => appearance.subscribe(listener),
      }),
    })
    ctx.effect(() => {
      void ctx.configForms.describe().ensure()
      return controller.start()
    }, 'seasonal-theme: decorate while the christmas theme is in use')
    const plugin = metadata?.plugin
    if (plugin === undefined) return
    // frame-layout owns the strip and renders nothing for this item when another frame owns the layout.
    const Countdown = (_props: StatusItemProps): JSX.Element | null => <CountdownStatusItem controller={controller} />
    ctx.effect(
      () =>
        plugin.add(StatusItems, {
          id: '@dshfiles/seasonal-theme',
          side: 'global',
          order: 90,
          label: 'Christmas',
          summaryLabel: false,
          component: plugin.bind(Countdown),
        }),
      'seasonal-theme: Christmas countdown status item',
    )
  },
})
