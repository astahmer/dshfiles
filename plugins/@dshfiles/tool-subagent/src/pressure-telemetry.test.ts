import { recordSpans } from '@dshfiles/dshx/tracing'
import { afterEach, expect, it, vi } from 'vitest'
import { FileHolders } from './fd-holders.js'
import { HostPressure } from './pressure.js'

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(async () => '10 0 100'),
  readdir: vi.fn(async () => []),
  readlink: vi.fn(async () => '/not-recorded'),
}))

const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

it('records pressure and holder reads without process details', async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
  using recording = recordSpans()
  expect(await HostPressure.read()).toMatchObject({ openFiles: 10, maxFiles: 100 })
  expect(await FileHolders.top(5)).toEqual([])
  const spans = recording.spans
  expect(spans.map(span => span.name)).toEqual(['host pressure read', 'file holders read'])
  expect(JSON.stringify(spans.map(span => span.attributes))).not.toContain('/not-recorded')
  expect(JSON.stringify(spans.map(span => span.attributes))).not.toContain('/proc')
})
