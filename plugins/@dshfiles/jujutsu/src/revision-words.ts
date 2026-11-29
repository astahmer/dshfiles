/**
 * How a revision reads to a person. jj's own words ("(empty)", "(no description)", "immutable") and its italic
 * parentheses leaked into History and Source control (round ten: "(empty) (no description)" twice in a row, a
 * clipped italic parenthesis); these are the plain words every view shares.
 */
export interface RevisionTitle {
  readonly text: string
  /** The text is a placeholder, not the author's words: draw it in secondary ink. */
  readonly placeholder: boolean
}

export const NO_DESCRIPTION = 'No description'
export const NO_CHANGES = 'No changes'
/** jj's "immutable": already on a trunk or pushed, so jj will not rewrite it. */
export const LOCKED_LABEL = 'Locked'
export const LOCKED_HINT = 'Already on main or pushed: jj will not rewrite it.'

/** The description's first line; a revision with none says whether it changes anything at all. */
export const revisionTitle = (revision: { readonly description: string; readonly empty?: boolean }): RevisionTitle => {
  const line = revision.description.split('\n')[0]?.trim() ?? ''
  if (line.length > 0) return { text: line, placeholder: false }
  return { text: revision.empty === true ? NO_CHANGES : NO_DESCRIPTION, placeholder: true }
}

/** One line for a dialog or a label: the title, never jj's parenthesised placeholders. */
export const revisionTitleText = (revision: { readonly description: string; readonly empty?: boolean }): string => revisionTitle(revision).text

/** A described revision that changes no file says so after its title; an undescribed one already said it. */
export const showsNoChangesNote = (revision: { readonly description: string; readonly empty: boolean }): boolean =>
  revision.empty && !revisionTitle(revision).placeholder
