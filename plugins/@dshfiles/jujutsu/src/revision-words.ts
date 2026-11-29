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

/**
 * The description's first line, or "No description". Round ten 10b: an undescribed working copy read "No changes"
 * beside "Working copy clean.", which says the same thing about files; whether a revision is empty is its own note.
 */
const title = (revision: { readonly description: string; readonly empty?: boolean }): RevisionTitle => {
  const line = revision.description.split('\n')[0]?.trim() ?? ''
  if (line.length > 0) return { text: line, placeholder: false }
  return { text: NO_DESCRIPTION, placeholder: true }
}

/** One line for a dialog or a label: the title, never jj's parenthesised placeholders. */
const titleText = (revision: { readonly description: string; readonly empty?: boolean }): string => title(revision).text

/** An empty revision (it changes no file) says so after its title, where nothing else on the row does. */
const showsNoChangesNote = (revision: { readonly description: string; readonly empty: boolean }): boolean => revision.empty

/** The plain words every revision view shares. */
export class RevisionWords {
  static readonly title = title
  static readonly titleText = titleText
  static readonly showsNoChangesNote = showsNoChangesNote
}
