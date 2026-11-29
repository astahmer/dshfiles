import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { InputTriggerController, SETTLE_DEADLINE_MS, type SourceRoster } from '../src/client/controller.js'
import type { TriggerHit } from '../src/core/contract.js'
import type { InputTriggerSource } from '../src/types.js'

// Round ten R1: the composer's + button on an unsent thread opened a menu over two skeleton bars that never resolved,
// because the Host command catalog waits for a Host Session the draft does not have yet.

const hit: TriggerHit = { trigger: '/', query: '', quoted: false, position: 'leading', span: { start: 0, end: 0, draftRev: 1 } }

const source = (name: string, candidates: InputTriggerSource['candidates']): InputTriggerSource => ({
  name,
  trigger: '/',
  candidates,
  onPick: () => undefined,
})

const never = source('command', () => new Promise(() => {}))
const btw = source('btw', async () => [{ name: 'btw' }])
const roster: SourceRoster = { sources: trigger => [never, btw].filter(item => item.trigger === trigger), all: () => [never, btw] }

const controllerOf = () => new InputTriggerController({ actx: new Context(), sessionId: SessionId('session-1'), roster })

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('settles a source that never answers to unavailable instead of pending forever', async () => {
  const controller = controllerOf()
  controller.toggleSource('command', hit)
  await vi.advanceTimersByTimeAsync(0)
  expect(controller.menu.getSnapshot().groups).toEqual([{ source: 'command', status: 'pending', items: [] }])
  await vi.advanceTimersByTimeAsync(SETTLE_DEADLINE_MS)
  const state = controller.menu.getSnapshot()
  expect(state.open).toBe(true)
  expect(state.groups).toEqual([{ source: 'command', status: 'unavailable', items: [] }])
})

it('lets a late answer for the same menu replace the unavailable line', async () => {
  let answer: (items: readonly { name: string }[]) => void = () => undefined
  const late = source('command', () => new Promise(resolve => (answer = resolve)))
  const controller = new InputTriggerController({
    actx: new Context(),
    sessionId: SessionId('session-1'),
    roster: { sources: () => [late], all: () => [late] },
  })
  controller.toggleSource('command', hit)
  await vi.advanceTimersByTimeAsync(SETTLE_DEADLINE_MS)
  expect(controller.menu.getSnapshot().groups[0]?.status).toBe('unavailable')
  answer([{ name: 'model' }])
  await vi.advanceTimersByTimeAsync(0)
  expect(controller.menu.getSnapshot().groups).toEqual([{ source: 'command', status: 'ready', items: [{ name: 'model', label: 'Model' }] }])
})

it('opens every source of the trigger from the + button, the rows typing / shows', async () => {
  const controller = controllerOf()
  controller.toggleTrigger(hit)
  await vi.advanceTimersByTimeAsync(0)
  const state = controller.menu.getSnapshot()
  expect(state.launcher).toBe('/')
  expect(state.groups.map(group => [group.source, group.status])).toEqual([
    ['command', 'pending'],
    ['btw', 'ready'],
  ])
  controller.toggleTrigger(hit)
  expect(controller.menu.getSnapshot().open).toBe(false)
})

it('leaves out the sources the caller says cannot answer, so an unsent thread shows no skeleton', async () => {
  const controller = controllerOf()
  controller.toggleTrigger(hit, { exclude: ['command'] })
  await vi.advanceTimersByTimeAsync(0)
  expect(controller.menu.getSnapshot().groups).toEqual([{ source: 'btw', status: 'ready', items: [{ name: 'btw' }] }])
  await vi.advanceTimersByTimeAsync(SETTLE_DEADLINE_MS)
  expect(controller.menu.getSnapshot().groups.map(group => group.status)).toEqual(['ready'])
})
