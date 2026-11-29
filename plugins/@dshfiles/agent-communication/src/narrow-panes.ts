/**
 * Below 60rem the three panes do not fit side by side, so the page becomes list → detail: the conversation list,
 * then (after a pick) the conversation with a way back, and the message context under it only once a message is
 * chosen. The pane that is not current hides by container query, so a wide pane keeps all three.
 */
export type NarrowPane = 'list' | 'conversation'
export const NARROW_HIDDEN = 'dshx:@max-[60rem]:hidden'
export const narrowPaneClasses = (pane: NarrowPane, hasSelectedMessage: boolean) => ({
  list: pane === 'conversation' ? NARROW_HIDDEN : undefined,
  conversation: pane === 'list' ? NARROW_HIDDEN : undefined,
  context: pane === 'list' || !hasSelectedMessage ? NARROW_HIDDEN : undefined,
})
