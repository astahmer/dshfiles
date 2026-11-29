import { expect, test } from 'vitest'
import { localSidebarSessionIds } from './sidebar-session-identity.js'

test('suppresses only the proven mirror of a remote row, not equal titles or ID collisions', () => {
  const ids = ['mirror', 'local-collision', 'other-runtime', 'same-title', 'offline']
  const byId = {
    mirror: { mirroredRuntimeId: 'runtime-a', title: 'Repeated title' },
    'local-collision': { title: 'Repeated title' },
    'other-runtime': { mirroredRuntimeId: 'runtime-b', title: 'Repeated title' },
    'same-title': { title: 'Repeated title' },
    offline: { mirroredRuntimeId: 'runtime-a', title: 'Repeated title' },
  }
  const threads = ['mirror', 'local-collision', 'other-runtime'].map(sessionId => ({ runtimeId: 'runtime-a', sessionId }))
  expect(localSidebarSessionIds({ ids, byId, threads })).toEqual(ids.slice(1))
  // Loading/offline inventory and old Hosts must not make a thread disappear.
  expect(localSidebarSessionIds({ ids, byId, threads: [] })).toEqual(ids)
  expect(localSidebarSessionIds({ ids, byId: {}, threads })).toEqual(ids)
})
