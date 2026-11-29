import { Fragment, type ReactNode } from 'react'

/**
 * Copy keeps a command between backticks so it reads as one token in every language; the page draws it as code, never
 * as raw backticks (round ten: "run `secret unlock --store`" printed with its backticks).
 */
export const inlineCodeParts = (text: string): readonly { readonly code: boolean; readonly text: string }[] =>
  text.split(/`([^`]+)`/u).flatMap((part, index) => (part === '' ? [] : [{ code: index % 2 === 1, text: part }]))

export const InlineCode = (props: { readonly text: string }): ReactNode =>
  inlineCodeParts(props.text).map((part, index) => (
    <Fragment key={`${String(index)}:${part.text}`}>
      {part.code ? <code className="dshx:rounded-sm dshx:bg-muted dshx:px-1 dshx:font-mono! dshx:text-[0.92em]">{part.text}</code> : part.text}
    </Fragment>
  ))
