import { Fragment, type ReactNode } from 'react'

/**
 * Splits an identifier after each separator (`_ . / : - @`) so a narrow column wraps `activity_timeline_attention`
 * between its words, never inside one (`attentio` / `n`). Pair it with `break-words`, never `break-all`.
 */
export const idSegments = (id: string): readonly string[] => id.match(/[^_./:@-]+[_./:@-]*|[_./:@-]+/gu) ?? [id]

export const BreakableId = (props: { readonly id: string }): ReactNode =>
  idSegments(props.id).map((segment, index) => (
    <Fragment key={`${index}:${segment}`}>
      {index === 0 ? null : <wbr />}
      {segment}
    </Fragment>
  ))
