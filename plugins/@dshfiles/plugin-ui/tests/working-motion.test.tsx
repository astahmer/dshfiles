import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { STILL_INDICATORS_ATTRIBUTE, WorkingMotion, useWorkingMotion } from '../src/lib/working-motion.js'

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute(STILL_INDICATORS_ATTRIBUTE)
})

describe('WorkingMotion', () => {
  it('holds the indicators still on html[data-still-indicators] while the owner says so, and gives motion back on unmount', () => {
    const hook = renderHook(({ animate }) => useWorkingMotion(animate), { initialProps: { animate: true } })
    expect(document.documentElement.hasAttribute(STILL_INDICATORS_ATTRIBUTE)).toBe(false)
    hook.rerender({ animate: false })
    expect(document.documentElement.hasAttribute(STILL_INDICATORS_ATTRIBUTE)).toBe(true)
    expect(WorkingMotion.animates()).toBe(false)
    hook.rerender({ animate: true })
    expect(WorkingMotion.animates()).toBe(true)
    hook.rerender({ animate: false })
    hook.unmount()
    expect(WorkingMotion.animates()).toBe(true)
  })

  it('stops the spinners and the shimmer under the attribute in the shared sheet', () => {
    const styles = readFileSync(join(process.cwd(), 'src/styles.css'), 'utf8')
    const still = /html\[data-still-indicators\]\s*:where\(([^)]*)\)\s*\{\s*animation: none !important;/u.exec(styles)
    expect(still).not.toBeNull()
    for (const selector of ['[data-glyph-spinner]', '.dshx-live-shimmer-copy']) expect(still?.[1]).toContain(selector)
    expect(styles).toMatch(/html\[data-still-indicators\] \.dshx-live-shimmer-sweep\s*\{\s*display: none !important;/u)
  })
})
