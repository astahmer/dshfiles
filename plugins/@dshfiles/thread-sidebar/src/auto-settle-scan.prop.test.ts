import { Gen } from '@maple-dev/effect-prop'
import { prop } from '@maple-dev/effect-prop/vitest'
import { expect } from 'vitest'
import { AutoSettleScanModel, type ScannedSession } from './auto-settle-scan.js'

// Earlier-index parents produce bounded acyclic forests without rejecting generated inputs.
// Structural array shrinking retains a valid forest, including the minimal parent/child case.
const forests = Gen.array(Gen.struct({ parent: Gen.int(-1, 31), work: Gen.int(0, 3) }), { minLength: 1, maxLength: 32 })

prop(
  'automatic settle protects exactly the ancestors of working sessions regardless of listing order',
  forests,
  specs => {
    const parents = specs.map((spec, index) => (index === 0 || spec.parent < 0 ? -1 : spec.parent % index))
    const sessions: ScannedSession[] = specs.map((spec, index) => ({
      id: String(index),
      parentId: parents[index] === -1 ? undefined : String(parents[index]),
      blank: false,
      updatedAt: 0,
      running: spec.work === 1,
      pendingInteraction: spec.work === 2,
      workingJobs: spec.work === 3,
    }))
    // Independent oracle walks UP from workers, unlike production's downward subtree traversal.
    const protectedIds = new Set<string>()
    for (const [index, spec] of specs.entries()) {
      if (spec.work === 0) continue
      for (let ancestor = index; ancestor !== -1; ancestor = parents[ancestor] ?? -1) protectedIds.add(String(ancestor))
    }
    for (const listing of [sessions, sessions.toReversed()]) {
      for (const session of sessions) {
        const outcome = AutoSettleScanModel.requestOutcome({
          sessionId: session.id,
          sessions: listing,
          policy: { autoSettleDisabledSessionIds: [] },
          archivedSessionIds: new Set(),
          pinnedSessionIds: new Set(),
          settledSessionIds: new Set(),
        })
        expect(outcome !== 'settle', `protection for session ${session.id}`).toBe(protectedIds.has(session.id))
      }
    }
  },
  { seed: 157660282, runs: 250, maxShrinks: 500, regressions: 'src/fixtures/auto-settle-property', testTimeout: 10_000 },
)
