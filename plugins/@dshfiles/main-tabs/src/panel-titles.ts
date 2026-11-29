import { DESTINATIONS, KNOWN_SECTIONS, type DestinationSection } from '@dshfiles/thread-sidebar/destinations'
import { panelTabTitle, withoutPluginPrefix, type PanelTitle } from '@dshfiles/workbench/registry'

/**
 * Tab titles for pages the shell lists as destination sections (plan `docs/ade-ux` §5: labels never show plugin
 * names). "Usage: Analytics" becomes "Usage", the section's own label; contributed sections win over the built-in table.
 */
const destinationTitles = (contributed: readonly DestinationSection[]): readonly PanelTitle[] =>
  [...KNOWN_SECTIONS, ...contributed].map(section => {
    const destination = DESTINATIONS.find(candidate => candidate.id === section.destination)?.label ?? section.destination
    // A destination and its page share one name (DESIGN.md): "Inbox", never "Inbox › Inbox" (round ten).
    return {
      panelId: section.panelId,
      title: section.label,
      discoveryTitle: destination === section.label ? section.label : `${destination} › ${section.label}`,
    }
  })

/** One main panel's tab title from its navigation label: a destination section label, else the label without its prefix. */
const titleOf = (panelId: string, navigationLabel: string | undefined, titles: readonly PanelTitle[]): string | undefined =>
  panelTabTitle(panelId, navigationLabel, titles)

/**
 * A page tab's title as drawn: the title the tab was opened with (stored with the tab, possibly before this rule),
 * else its navigation title, else a name from its id. Every one of them loses a `Plugin: ` prefix ("Schedule: Schedules").
 */
const tabTitleOf = (stored: string | undefined, navigationTitle: string | undefined, fallback: string): string =>
  withoutPluginPrefix(stored ?? navigationTitle ?? fallback)

export class PanelTitlesModel {
  static readonly destinationTitles = destinationTitles
  static readonly titleOf = titleOf
  static readonly tabTitleOf = tabTitleOf
}
