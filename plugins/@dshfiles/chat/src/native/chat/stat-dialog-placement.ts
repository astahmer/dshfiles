/**
 * Where a composer statistics panel opens (unslop round ten). Its pill sits on the meter line under the composer card,
 * so a panel placed above the pill covered the card's model chip and Send. It opens above the card instead.
 */

/** Gap between the panel and the composer card, as between the panel and its pill. */
const GAP_PX = 8

/**
 * The panel's `bottom` inset (px from the viewport's bottom edge) that keeps it above the composer card holding
 * `trigger`, or null outside a composer (the CSS anchor placement then applies).
 * @param trigger - the pill's root element.
 * @param viewportHeight - `window.innerHeight`.
 */
export const aboveComposerCard = (trigger: Element | null, viewportHeight: number): number | null => {
  const dock = trigger?.closest('[data-composer-dock]')
  const card = dock?.parentElement?.querySelector('[data-composer-card]')
  if (card === null || card === undefined) return null
  const top = card.getBoundingClientRect().top
  return Math.max(12, viewportHeight - top + GAP_PX)
}
