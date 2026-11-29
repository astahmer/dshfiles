import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, expect, it } from 'vitest'
import { ThreadViewFacets } from './thread-view-facets.tsx'
import type { ThreadViewDetail } from './thread-view-details.ts'
import type { ThreadView } from './thread-views.ts'

// Unslop round ten: the New tab chooser listed Trajectory, Traces and Requests with one shared glyph and no
// description, because every thread view's guide entry was { title, icon: ViewGlyph }.

interface GuideEntry {
  readonly id: string
  readonly icon?: unknown
  readonly description?: () => string
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

const fixture = async () => {
  const ctx = new Context()
  cleanups.push(() => void ctx.fiber.dispose())
  const guides = new Map<string, GuideEntry>()
  ctx.provide('sidebarRightTabs', {
    register: (definition: { readonly kind: string; readonly guide: readonly GuideEntry[] }) => {
      const entry = definition.guide[0]
      if (entry !== undefined) guides.set(definition.kind, entry)
      return () => {
        guides.delete(definition.kind)
      }
    },
  })
  ctx.provide('sidebarRight', { openTab: () => undefined, mounted: createSnapshotStore<string | undefined>(undefined) })
  ctx.provide('slots', { register: () => () => undefined })
  const views = createSnapshotStore<readonly ThreadView[]>([
    { id: 'trajectory', label: 'Trajectory' } as ThreadView,
    { id: 'traces', label: 'Traces' } as ThreadView,
  ])
  ThreadViewFacets.register({ ctx, views, panel: createSnapshotStore(undefined), openThread: () => undefined })
  const details = createSnapshotStore<readonly ThreadViewDetail[]>([])
  cleanups.push(ThreadViewFacets.bindDetails({ get: details.getSnapshot, subscribe: details.subscribe }))
  // The facets register inside an inject scope, which starts after this tick.
  await new Promise(resolve => setTimeout(resolve, 0))
  const guideOf = (viewId: string): GuideEntry | undefined => [...guides.values()].find(entry => entry.id === `thread-view-${viewId}`)
  return { details, guideOf }
}

it('gives a described view its own glyph and line, and keeps the generic glyph without one', async () => {
  const { details, guideOf } = await fixture()
  const generic = guideOf('traces')?.icon
  expect(generic).toBeDefined()
  expect(guideOf('traces')?.description).toBeUndefined()
  const Footprints = () => null
  details.set([{ viewId: 'trajectory', description: () => "Every step this thread's agent took, as a timeline.", icon: Footprints }])
  expect(guideOf('trajectory')?.icon).toBe(Footprints)
  expect(guideOf('trajectory')?.description?.()).toBe("Every step this thread's agent took, as a timeline.")
  expect(guideOf('traces')?.icon).toBe(generic)
  details.set([])
  expect(guideOf('trajectory')?.icon).toBe(generic)
  expect(guideOf('trajectory')?.description).toBeUndefined()
})
