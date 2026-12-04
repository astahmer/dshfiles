import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(import.meta.dirname, '../src/seasonal.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '')

/** Top-level rules as selector → body, ignoring at-rule blocks. */
const rules = (source: string): { readonly selector: string; readonly body: string }[] =>
  [...source.matchAll(/([^{}@]+)\{([^{}]*)\}/gu)].map(match => ({ selector: (match[1] ?? '').trim(), body: match[2] ?? '' }))

const reducedMotion = (() => {
  const start = css.indexOf('@media (prefers-reduced-motion: reduce)')
  if (start < 0) return ''
  let depth = 0
  for (let index = css.indexOf('{', start); index < css.length; index++) {
    if (css[index] === '{') depth++
    if (css[index] === '}' && --depth === 0) return css.slice(start, index + 1)
  }
  return ''
})()

describe('seasonal stylesheet', () => {
  it('stops every animation it starts when the system asks for less motion', () => {
    const animated = rules(css.replace(reducedMotion, '').replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/gu, '')).filter(rule =>
      /(^|;|\s)animation\s*:/u.test(rule.body),
    )
    expect(animated.length).toBeGreaterThan(0)
    const normalise = (selector: string): string => selector.trim().replace(/\s+/gu, ' ')
    // Exactly the animated selector: a looser one (fewer <html> flags) is less specific and loses to the animated rule.
    const stopped = new Set(
      rules(reducedMotion.slice(reducedMotion.indexOf('{') + 1))
        .filter(rule => /animation\s*:\s*none/u.test(rule.body))
        .flatMap(rule => rule.selector.split(',').map(normalise)),
    )
    for (const rule of animated)
      for (const selector of rule.selector.split(',')) expect(stopped.has(normalise(selector)), `no reduced-motion rule for ${normalise(selector)}`).toBe(true)
  })

  it('animates only opacity and transform, so the compositor runs it without layout or paint', () => {
    const frames = [...css.matchAll(/@keyframes[^{]+\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/gu)].map(match => match[1] ?? '')
    expect(frames.length).toBeGreaterThan(0)
    for (const frame of frames) {
      const properties = [...frame.matchAll(/([a-z-]+)\s*:/gu)].map(match => match[1])
      expect(properties.every(property => property === 'opacity' || property === 'transform')).toBe(true)
    }
  })

  it('keeps the garland inside the sidebar header row, where the column below cannot paint over its bulbs', () => {
    const garland = rules(css).filter(rule => rule.selector.includes('[data-sidebar-brand-row]::before') && /\bbottom\s*:/u.test(rule.body))
    expect(garland.length).toBeGreaterThan(0)
    for (const rule of garland) expect(Number.parseFloat(rule.body.match(/\bbottom\s*:\s*(-?[\d.]+)px/u)?.[1] ?? 'NaN')).toBeGreaterThanOrEqual(0)
  })

  it('applies nothing unless the seasonal theme attribute is on <html>', () => {
    const decorating = rules(css.replace(reducedMotion, '')).filter(rule => !rule.selector.startsWith('from') && !rule.selector.startsWith('to'))
    for (const rule of decorating) for (const selector of rule.selector.split(',')) expect(selector.trim()).toMatch(/^html\[data-seasonal-theme\]/u)
  })
})
