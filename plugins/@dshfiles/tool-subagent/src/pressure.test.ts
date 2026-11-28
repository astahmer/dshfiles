import { describe, expect, it } from 'vitest'
import { parseLinuxFileCounters, parseMacFileCounters, pressureVerdict } from './pressure.ts'
import type { HostPressure, PressureLimits } from './pressure.ts'

const limits: PressureLimits = { maxOpenFileRatio: 0.6, maxLoadPerCore: 3 }

const reading = (input: Partial<HostPressure> = {}): HostPressure => ({
  openFiles: 1_000,
  maxFiles: 184_320,
  loadAverage: 1,
  cpuCount: 10,
  ...input,
})

describe('open-file counters', () => {
  it('reads the two macOS sysctl values', () => {
    expect(parseMacFileCounters('8177\n184320\n')).toEqual({ openFiles: 8_177, maxFiles: 184_320 })
  })

  it('subtracts the unused handles from the allocated ones on Linux', () => {
    expect(parseLinuxFileCounters('1234\t0\t9223372036854775807\n')).toEqual({ openFiles: 1_234, maxFiles: 9_223_372_036_854_775_807 })
    expect(parseLinuxFileCounters('5000 12 65536')).toEqual({ openFiles: 4_988, maxFiles: 65_536 })
  })

  it('has no reading for output it cannot parse', () => {
    expect(parseMacFileCounters('not a number')).toBeUndefined()
    expect(parseLinuxFileCounters('')).toBeUndefined()
  })
})

describe('host pressure thresholds', () => {
  it('admits a host below both limits', () => {
    expect(pressureVerdict(reading(), limits)).toEqual({ blocked: false })
  })

  it('admits exactly at the file ratio and blocks just above it', () => {
    expect(pressureVerdict(reading({ openFiles: 110_592 }), limits).blocked).toBe(false)
    expect(pressureVerdict(reading({ openFiles: 110_593 }), limits)).toMatchObject({
      blocked: true,
      reason: '110593 of 184320 open files (60 %) is above the 60 % limit',
    })
  })

  it('admits exactly at three times the core count and blocks above it', () => {
    expect(pressureVerdict(reading({ loadAverage: 30, cpuCount: 10 }), limits).blocked).toBe(false)
    expect(pressureVerdict(reading({ loadAverage: 30.2, cpuCount: 10 }), limits)).toMatchObject({
      blocked: true,
      reason: 'load average 30.2 is above 3 × 10 cores',
    })
  })

  it('follows the configured limits instead of the defaults', () => {
    const strict: PressureLimits = { maxOpenFileRatio: 0.1, maxLoadPerCore: 0.5 }
    expect(pressureVerdict(reading({ openFiles: 90_000, loadAverage: 0.5 }), strict).blocked).toBe(true)
  })

  it('ignores a host that reports no file ceiling', () => {
    expect(pressureVerdict(reading({ maxFiles: 0 }), limits)).toEqual({ blocked: false })
  })

  it('reports the file limit before the load limit when both are crossed', () => {
    expect(pressureVerdict(reading({ openFiles: 180_000, loadAverage: 64 }), limits).reason).toContain('open files')
  })
})
