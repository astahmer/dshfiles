import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { en } from '../src/native/task-manager-locales.ts'

const read = (name: string): string => readFileSync(new URL(`../src/native/${name}`, import.meta.url), 'utf8')

describe('Schedules takes the Automations page pattern (round ten)', () => {
  const page = read('TaskManagerPage.tsx')
  const css = read('TaskManagerPage.module.css')

  it('has one New: the header primary, no split pill and no second New in the empty state', () => {
    expect(page).not.toContain('css.createMore')
    expect(page).not.toContain('<ScheduleEmptyIllustration')
    expect(page).not.toContain('css.emptyAction')
    expect(page.match(/\{t\('empty\.action'\)\}/gu)?.length).toBe(1)
    expect(en['host.chatCreate']).toBe('Ask in a new thread')
  })

  it('marks its title with the rail clock in the Work tone, as every destination page does (10b)', () => {
    expect(page).toContain('<span className={css.titleMark} aria-hidden="true" data-slot="page-title-mark"><IconClockOutlineRegular size={18} /></span>')
    expect(css).toContain('color: var(--dshx-nav-tone-work')
  })

  it('says the next step in the empty sentence', () => {
    expect(en['list.emptyActive']).toContain('New schedule')
  })

  it('sits in the kit lane frame: start-aligned, 880px of content, the 24px inset', () => {
    expect(css).not.toContain('margin: 0 auto;')
    expect(css).toContain('max-width: 880px;')
    expect(css).toContain('padding: 0 24px 48px;')
  })
})
