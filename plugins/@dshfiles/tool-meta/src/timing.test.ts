import { formatClockTime } from '@dshfiles/plugin-ui/lib/format-clock-time'
import { describe, expect, it } from 'vitest'
import type { ToolMetaTranslate } from './locales.js'
import { ToolTimingModel, type WaitTimerOwner } from './timing.js'

const templates = new Map([
  ['secondsAgo', '{n} s ago'],
  ['minutesAgo', '{n} min ago'],
  ['hoursAgo', '{n} h ago'],
  ['daysAgo', '{n} d ago'],
  ['runningLabel', 'Running for {duration}, started {start}'],
  ['finishedLabel', 'Took {duration}, started {start}'],
  ['endedLabel', 'Finished {end}'],
  ['waitElapsed', 'Waiting for {duration}'],
  ['waitingForJobOutput', 'Waiting for job output'],
  ['waitingForAllJobs', 'Waiting for all running background jobs to settle'],
  ['waitingForJob', 'Waiting for 1 background job to finish'],
  ['waitingForJobs', 'Waiting for {count} background jobs to finish'],
  ['waitingForAnyJobs', 'Waiting for any of {count} background jobs to finish'],
  ['waitRemaining', '{duration} until wait timeout'],
  ['waitProgress', 'Wait timeout countdown: {remaining} remaining of {timeout}'],
])
const t: ToolMetaTranslate = (key, params) => (templates.get(key) ?? key).replaceAll(/\{(\w+)\}/g, (_match, name: string) => String(params?.[name] ?? ''))

const at = (time: string): number => new Date(`2026-10-14T${time}`).getTime()

describe('toolTimingOf', () => {
  it('reads a running call from its dispatch time and a settled one from its call and result times', () => {
    expect(ToolTimingModel.toolTimingOf({ phase: 'preparing' })).toBeNull()
    expect(ToolTimingModel.toolTimingOf({ phase: 'start', block: { time: 1_000 } })).toEqual({ kind: 'running', startedAt: 1_000 })
    expect(ToolTimingModel.toolTimingOf({ phase: 'result', block: { time: 2_200, callTime: 1_000 } })).toEqual({
      kind: 'finished',
      startedAt: 1_000,
      endedAt: 2_200,
    })
    expect(ToolTimingModel.toolTimingOf({ phase: 'result', block: { time: 2_200, callTime: null } })).toEqual({ kind: 'ended', endedAt: 2_200 })
  })

  it('reports an owner the native renderer reshaped instead of guessing', () => {
    expect(ToolTimingModel.toolTimingOf({ phase: 'start', block: { time: Number.NaN } })).toBeUndefined()
    expect(ToolTimingModel.toolTimingOf({ phase: 'result', block: { time: 2_200, callTime: Number.POSITIVE_INFINITY } })).toBeUndefined()
  })
})

describe('waitTimerOf', () => {
  const waitCall = (toolName: WaitTimerOwner['toolName'], args: string): WaitTimerOwner => ({
    phase: 'start',
    toolName,
    block: { time: 1_000, argsRaw: args },
  })

  it('shows elapsed and remaining time for an explicit timed job wait', () => {
    expect(ToolTimingModel.waitTimerOf(waitCall('job_output', '{"wait":true,"timeout_ms":300000}'), 91_000)).toEqual({
      timeoutMs: 300_000,
      elapsedMs: 90_000,
      remainingMs: 210_000,
      waitingFor: 'job-output',
    })
    expect(ToolTimingModel.waitTimerOf(waitCall('background_jobs_wait', '{"jobIds":["one","two"],"timeoutMs":120000}'), 181_000)).toEqual({
      timeoutMs: 120_000,
      elapsedMs: 180_000,
      remainingMs: 0,
      waitingFor: { kind: 'jobs', count: 2, until: 'settled' },
    })
    expect(ToolTimingModel.waitTimerOf(waitCall('background_jobs_wait', '{}'), 91_000)).toEqual({
      timeoutMs: undefined,
      elapsedMs: 90_000,
      remainingMs: undefined,
      waitingFor: 'all-jobs',
    })
    expect(ToolTimingModel.waitTimerOf(waitCall('background_jobs_wait', '{"jobIds":["one","two"],"until":"any-settled"}'), 91_000)?.waitingFor).toEqual({
      kind: 'jobs',
      count: 2,
      until: 'any-settled',
    })
  })

  it('shows indeterminate elapsed time without a timeout, and omits malformed or non-wait calls', () => {
    expect(ToolTimingModel.waitTimerOf(waitCall('job_output', '{"wait":true}'), 91_000)).toEqual({
      timeoutMs: undefined,
      elapsedMs: 90_000,
      remainingMs: undefined,
      waitingFor: 'job-output',
    })
    expect(ToolTimingModel.waitTimerOf(waitCall('job_output', '{"wait":false,"timeout_ms":300000}'), 91_000)).toBeUndefined()
    expect(ToolTimingModel.waitTimerOf(waitCall('background_jobs_wait', '{'), 91_000)).toBeUndefined()
  })
})

describe('formatDuration', () => {
  it('speaks the kit grammar: whole seconds, no space before the unit, padded after minutes (DESIGN.md › Durations)', () => {
    expect(ToolTimingModel.formatDuration(3_100)).toBe('3s')
    expect(ToolTimingModel.formatDuration(1_234)).toBe('1s')
    expect(ToolTimingModel.formatDuration(42_900)).toBe('42s')
    expect(ToolTimingModel.formatDuration(125_000)).toBe('2m 05s')
    expect(ToolTimingModel.formatDuration(3_720_000)).toBe('1h 02m')
    expect(ToolTimingModel.formatDuration(-50)).toBe('0s')
  })
})

describe('formatMoment', () => {
  it('shows the clock time today and adds the day otherwise', () => {
    expect(ToolTimingModel.formatMoment({ at: at('14:02:11'), now: at('15:00:00'), format: 'absolute', t })).toBe(formatClockTime(at('14:02:11')))
    expect(ToolTimingModel.formatMoment({ at: at('14:02:11') - 86_400_000, now: at('15:00:00'), format: 'absolute', t })).toMatch(
      new RegExp(`13.* ${formatClockTime(at('14:02:11'))}$`, 'u'),
    )
  })

  it('counts back from now in the relative format', () => {
    const now = at('15:00:00')
    expect(ToolTimingModel.formatMoment({ at: now - 12_000, now, format: 'relative', t })).toBe('12 s ago')
    expect(ToolTimingModel.formatMoment({ at: now - 5 * 60_000, now, format: 'relative', t })).toBe('5 min ago')
    expect(ToolTimingModel.formatMoment({ at: now - 3 * 3_600_000, now, format: 'relative', t })).toBe('3 h ago')
    expect(ToolTimingModel.formatMoment({ at: now - 2 * 86_400_000, now, format: 'relative', t })).toBe('2 d ago')
  })
})

describe('lineKey', () => {
  const now = at('15:00:00')
  const timing = { kind: 'finished' as const, startedAt: at('14:02:11'), endedAt: at('14:02:12.2') }
  const describedAt = (offset: number) => ToolTimingModel.describeTiming({ timing, now: now + offset, format: 'relative', t })
  const keyAt = (offset: number) => ToolTimingModel.lineKey({ described: describedAt(offset), waitTimer: undefined })

  it('stays equal while a tick changes nothing on screen and moves when it does', () => {
    expect(keyAt(0)).toBe(keyAt(1_000))
    expect(keyAt(60_000)).not.toBe(keyAt(0))
  })

  it('moves every second while a wait timer runs', () => {
    const waitTimerAt = (elapsedMs: number) => ({
      timeoutMs: 120_000,
      elapsedMs,
      remainingMs: 120_000 - elapsedMs,
      waitingFor: { kind: 'jobs' as const, count: 2, until: 'settled' as const },
    })
    const described = describedAt(0)
    expect(ToolTimingModel.lineKey({ described, waitTimer: waitTimerAt(90_000) })).not.toBe(
      ToolTimingModel.lineKey({ described, waitTimer: waitTimerAt(91_000) }),
    )
  })
})

describe('describeTiming', () => {
  it('shows the duration alone and keeps the start time for the hover label', () => {
    const now = at('14:02:15')
    expect(ToolTimingModel.describeTiming({ timing: { kind: 'running', startedAt: at('14:02:11') }, now, format: 'absolute', t })).toEqual({
      text: '4s',
      label: `Running for 4s, started ${formatClockTime(at('14:02:11'))}`,
    })
    expect(
      ToolTimingModel.describeTiming({ timing: { kind: 'finished', startedAt: at('14:02:11'), endedAt: at('14:02:11') + 1_200 }, now, format: 'relative', t }),
    ).toEqual({
      text: '1s',
      label: 'Took 1s, started 4 s ago',
    })
  })

  it('shows nothing for a call under a second, running or finished', () => {
    const now = at('14:02:11') + 400
    expect(ToolTimingModel.describeTiming({ timing: { kind: 'running', startedAt: at('14:02:11') }, now, format: 'absolute', t }).text).toBe('')
    expect(
      ToolTimingModel.describeTiming({ timing: { kind: 'finished', startedAt: at('14:02:11'), endedAt: at('14:02:11') + 40 }, now, format: 'absolute', t }),
    ).toEqual({ text: '', label: `Took 0s, started ${formatClockTime(at('14:02:11'))}` })
    expect(
      ToolTimingModel.describeTiming({ timing: { kind: 'finished', startedAt: at('14:02:11'), endedAt: at('14:02:11') + 999 }, now, format: 'absolute', t })
        .text,
    ).toBe('')
  })

  it('never prints a clock time on the row, even when only the end is known', () => {
    const now = at('14:02:15')
    expect(ToolTimingModel.describeTiming({ timing: { kind: 'ended', endedAt: at('14:02:12') }, now, format: 'absolute', t })).toEqual({
      text: '',
      label: `Finished ${formatClockTime(at('14:02:12'))}`,
    })
  })
})
