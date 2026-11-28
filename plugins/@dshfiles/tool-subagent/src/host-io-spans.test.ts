import { recordSpans } from '@dshfiles/dshx/tracing'
import { afterEach, describe, expect, it } from 'vitest'
import { FileHolders } from './fd-holders.ts'
import { HostPressure } from './pressure.ts'

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

/** A platform without open-file counters or a process listing: both reads return at once, with no command run. */
const onPlatformWithoutCounters = (): void => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
}

afterEach(() => {
  if (realPlatform !== undefined) Object.defineProperty(process, 'platform', realPlatform)
})

describe('host file pressure spans', () => {
  it('records one host pressure read span with the platform and whether a reading came back', async () => {
    using recorder = recordSpans()
    onPlatformWithoutCounters()
    expect(await HostPressure.read()).toBeUndefined()
    expect(recorder.span('host pressure read')?.attributes).toMatchObject({ 'os.type': 'win32', 'dshx.pressure.read': false })
  })

  it('records one file holders list span with the requested and reported counts', async () => {
    using recorder = recordSpans()
    onPlatformWithoutCounters()
    expect(await FileHolders.top(3)).toEqual([])
    expect(recorder.span('file holders list')?.attributes).toMatchObject({ 'os.type': 'win32', 'dshx.fd.limit': 3, 'dshx.fd.holders': 0 })
  })
})
