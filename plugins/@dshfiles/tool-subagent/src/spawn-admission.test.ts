import { describe, expect, it } from 'vitest'
import { awaitSpawnAdmission, resolveSpawnAdmission, SpawnPressureError } from './spawn-admission.ts'
import type { SpawnAdmissionDeps, SpawnAdmissionRow } from './spawn-admission.ts'
import type { HostPressure } from './pressure.ts'

const relaxed: HostPressure = { openFiles: 8_000, maxFiles: 184_320, loadAverage: 1, cpuCount: 10 }
const exhausted: HostPressure = { openFiles: 180_000, maxFiles: 184_320, loadAverage: 2, cpuCount: 10 }

/** A deps pair that walks the injected readings in order and advances a fake clock by each sleep. */
const scripted = (readings: readonly (HostPressure | undefined)[], row: SpawnAdmissionRow = {}): {
  deps: SpawnAdmissionDeps
  sleeps: number[]
  reads: () => number
} => {
  const queue = [...readings]
  const sleeps: number[] = []
  let clock = 0
  let reads = 0
  return {
    deps: {
      read: () => {
        reads += 1
        const next = queue.length > 1 ? queue.shift() : queue.at(0)
        return Promise.resolve(next)
      },
      sleep: (ms: number) => {
        sleeps.push(ms)
        clock += ms
        return Promise.resolve()
      },
      now: () => clock,
    },
    sleeps,
    reads: () => reads,
  }
}

const signal = () => new AbortController().signal

describe('spawn admission', () => {
  it('starts at once on a host below its limits, without sleeping', async () => {
    const scriptedReads = scripted([relaxed])
    const outcome = await awaitSpawnAdmission({ row: resolveSpawnAdmission({}), signal: signal(), deps: scriptedReads.deps })
    expect(outcome).toEqual({ waitedMs: 0 })
    expect(scriptedReads.sleeps).toEqual([])
  })

  it('holds the start, re-reads the host, and starts when pressure drops', async () => {
    const scriptedReads = scripted([exhausted, exhausted, relaxed])
    const outcome = await awaitSpawnAdmission({ row: resolveSpawnAdmission({}), signal: signal(), deps: scriptedReads.deps })
    expect(outcome).toEqual({
      waitedMs: 4_000,
      reason: '180000 of 184320 open files (98 %) is above the 60 % limit',
    })
    expect(scriptedReads.sleeps).toEqual([2_000, 2_000])
  })

  it('fails with the recovery path when the host never recovers', async () => {
    const scriptedReads = scripted([exhausted])
    const error = await awaitSpawnAdmission({ row: resolveSpawnAdmission({ timeoutMs: 5_000 }), signal: signal(), deps: scriptedReads.deps })
      .catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(SpawnPressureError)
    expect((error as Error).message).toContain('held the start for 5000 ms')
    expect((error as Error).message).toContain('spawnAdmission.timeoutMs')
    expect(scriptedReads.sleeps).toEqual([2_000, 2_000, 1_000])
  })

  it('fails at once when the configured timeout is zero', async () => {
    const scriptedReads = scripted([exhausted])
    await expect(awaitSpawnAdmission({ row: resolveSpawnAdmission({ timeoutMs: 0 }), signal: signal(), deps: scriptedReads.deps }))
      .rejects.toThrow(SpawnPressureError)
    expect(scriptedReads.sleeps).toEqual([])
  })

  it('reads nothing when the row is off', async () => {
    const scriptedReads = scripted([exhausted])
    const outcome = await awaitSpawnAdmission({ row: resolveSpawnAdmission({ enabled: false }), signal: signal(), deps: scriptedReads.deps })
    expect(outcome).toEqual({ waitedMs: 0 })
    expect(scriptedReads.reads()).toBe(0)
  })

  it('admits when the platform exposes no open-file counter', async () => {
    const scriptedReads = scripted([undefined])
    const outcome = await awaitSpawnAdmission({ row: resolveSpawnAdmission({}), signal: signal(), deps: scriptedReads.deps })
    expect(outcome).toEqual({ waitedMs: 0 })
  })

  it('follows the configured limits', async () => {
    const strict = resolveSpawnAdmission({ maxOpenFileRatio: 0.01 })
    const scriptedReads = scripted([relaxed])
    await expect(awaitSpawnAdmission({ row: strict, signal: signal(), deps: scriptedReads.deps })).rejects.toThrow(SpawnPressureError)
  })

  it('stops waiting when the caller cancels', async () => {
    const controller = new AbortController()
    const scriptedReads = scripted([exhausted])
    const pending = awaitSpawnAdmission({
      row: resolveSpawnAdmission({}),
      signal: controller.signal,
      deps: { ...scriptedReads.deps, sleep: () => { controller.abort(new Error('canceled')); return Promise.resolve() } },
    })
    await expect(pending).rejects.toThrow('canceled')
  })
})
