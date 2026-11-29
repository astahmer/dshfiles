import { ListCollapseIcon } from '@dshfiles/plugin-ui/icons'

/**
 * The page's rail glyph: the left-column entry and the title mark before its h1 draw the same icon. A feed of rows
 * with grouped routine events, distinct from Processes' list glyph (round ten 10b: the two pages drew one mark).
 */
export const PanelGlyph = (props: { readonly size?: number }): JSX.Element => <ListCollapseIcon aria-hidden size={props.size ?? 18} strokeWidth={1.7} />
