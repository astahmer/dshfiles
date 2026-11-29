/** The page's rail glyph: the left-column entry and the title mark before its h1 draw the same icon. */
export const PanelGlyph = (props: { readonly size?: number }): JSX.Element => (
  <svg aria-hidden width={props.size ?? 18} height={props.size ?? 18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
    <path d="M4 5.5h16v11H9l-5 3v-14Z" />
    <path d="M8 10h8M8 13.5h5" />
  </svg>
)
