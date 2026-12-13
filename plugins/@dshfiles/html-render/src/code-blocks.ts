import { parse, type DefaultTreeAdapterTypes } from 'parse5'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

/** A `<pre><code>` block that names its language and holds only text: its decoded code and where its markup sits. */
export interface CodeBlock {
  readonly language: string
  readonly code: string
  readonly start: number
  readonly end: number
}

const LANGUAGE_CLASS = /(?:^|\s)lang(?:uage)?-([^\s]+)/i
/** Cheap test that spares a page naming no language the cost of a parse. */
const MENTIONS_LANGUAGE = /\blang(?:uage)?-/i

const isElement = (node: Node): node is Element => 'tagName' in node

const languageOf = (element: Element): string | undefined => {
  const classes = element.attrs.find(attribute => attribute.name === 'class')?.value
  return classes === undefined ? undefined : LANGUAGE_CLASS.exec(classes)?.[1]?.toLowerCase()
}

const textOf = (element: Element): string | undefined => {
  let text = ''
  for (const child of element.childNodes) {
    // Any child element or comment means the author already marked the block up: it stays as written.
    if (child.nodeName !== '#text' || !('value' in child)) return undefined
    text += child.value
  }
  return text
}

const blockOf = (code: Element, pre: Element): CodeBlock | undefined => {
  const language = languageOf(code) ?? languageOf(pre)
  const location = code.sourceCodeLocation
  if (language === undefined || location?.startTag === undefined || location.endTag === undefined) return undefined
  const text = textOf(code)
  if (text === undefined || text.trim() === '') return undefined
  return { language, code: text, start: location.startTag.endOffset, end: location.endTag.startOffset }
}

/**
 * The highlightable blocks of a page, in source order. The HTML parser decides what is markup, so a `<pre>` written
 * inside a script, a style sheet, a comment or a `<template>` is never touched.
 */
const find = (html: string): readonly CodeBlock[] => {
  if (!MENTIONS_LANGUAGE.test(html)) return []
  const blocks: CodeBlock[] = []
  const pending: Node[] = [parse(html, { sourceCodeLocationInfo: true })]
  while (pending.length > 0) {
    const node = pending.pop()
    if (node === undefined || !('childNodes' in node)) continue
    for (const child of node.childNodes) {
      if (isElement(node) && node.tagName === 'pre' && isElement(child) && child.tagName === 'code') {
        const block = blockOf(child, node)
        if (block !== undefined) blocks.push(block)
      } else pending.push(child)
    }
  }
  return blocks.sort((left, right) => left.start - right.start)
}

export class CodeBlocks {
  static readonly find = find
}
