import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const bar = read('../src/native/chat/ThreadFindBar.module.css')
const kit = read('../../plugin-ui/src/styles.css')

/** The declarations of the rule whose selector is exactly `selector`. */
const rule = (css: string, selector: string): string => {
  const at = css.indexOf(`${selector} {`)
  return at < 0 ? '' : css.slice(at + selector.length + 2, css.indexOf('}', at))
}

/** The argument of the functional pseudo-class opening at `from` (just after its `(`), and the index after its `)`. */
const argument = (selector: string, from: number): [string, number] => {
  let depth = 1
  let at = from
  while (depth > 0 && at < selector.length) {
    if (selector[at] === '(') depth += 1
    if (selector[at] === ')') depth -= 1
    at += 1
  }
  return [selector.slice(from, at - 1), at]
}

/** Class-level specificity (classes, attributes, pseudo-classes) of one selector, per Selectors 4. */
const specificity = (selector: string): number => {
  let total = 0
  let at = 0
  while (at < selector.length) {
    const rest = selector.slice(at)
    const fn = /^:(where|is|not|has)\(/u.exec(rest)
    if (fn !== null) {
      const [inner, next] = argument(selector, at + fn[0].length)
      if (fn[1] !== 'where') total += Math.max(...splitList(inner).map(specificity))
      at = next
      continue
    }
    const attr = /^\[[^\]]*\]/u.exec(rest)
    if (attr !== null) {
      total += 1
      at += attr[0].length
      continue
    }
    const simple = /^(?:\.|:(?!:))[\w-]+/u.exec(rest)
    if (simple !== null) {
      total += 1
      at += simple[0].length
      continue
    }
    at += 1
  }
  return total
}

/** A selector list split on its top-level commas. */
const splitList = (list: string): string[] => {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let at = 0; at < list.length; at += 1) {
    if (list[at] === '(' || list[at] === '[') depth += 1
    if (list[at] === ')' || list[at] === ']') depth -= 1
    if (list[at] === ',' && depth === 0) {
      parts.push(list.slice(start, at).trim())
      start = at + 1
    }
  }
  parts.push(list.slice(start).trim())
  return parts
}

const KIT_RING = /\n(:where\([^{]*?\):focus-visible:not\(\[aria-invalid='true'\]\)[^{]*?) \{\n {2}outline: 2px solid/u.exec(kit)?.[1] ?? ''
const FIELD = ".bar .input:focus-visible:not([aria-invalid='true'])"
const RING = '.bar:has(.input:focus-visible)'

describe('the Ctrl+F bar is one field with one ring (round 36 Z1)', () => {
  it('reads the kit ring rule it has to outweigh', () => {
    expect(KIT_RING).not.toBe('')
    expect(specificity(KIT_RING)).toBe(3)
  })

  it('draws no ring on the focused input, at a specificity the kit ring rule cannot beat', () => {
    expect(rule(bar, FIELD)).toContain('outline: none;')
    expect(specificity(FIELD)).toBeGreaterThan(specificity(KIT_RING))
  })

  it("draws the one ring on the bar while its field has focus, 2px inside along the bar's radius", () => {
    expect(rule(bar, RING)).toContain('outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));')
    expect(rule(bar, RING)).toContain('outline-offset: -2px;')
    expect(rule(bar, '.bar')).toContain('border-radius: var(--dsw-radius-lg);')
  })
})
