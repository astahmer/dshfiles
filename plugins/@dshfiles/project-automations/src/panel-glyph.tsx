/** The page's rail glyph: the left-column entry and the title mark before its h1 draw the same icon. */
export const PanelGlyph = (props: { readonly size?: number }): JSX.Element => (
  <svg aria-hidden width={props.size ?? 18} height={props.size ?? 18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
    <circle cx="12" cy="13" r="7.5" />
    <path d="M12 9v4l2.5 2.5M9 3h6" />
  </svg>
)
