# Bounded property-test pilot

This is a test-only evaluation, not a replacement test framework or a runtime change.

## Library and compatibility

- [effect-prop](https://github.com/MapleTechLabs/effect-prop), MIT, copyright 2026 Makisuo, Inc.
- The actual npm release used is **`@maple-dev/effect-prop@0.0.0`**, whose registry `gitHead` is
  [`411122b0`](https://github.com/MapleTechLabs/effect-prop/tree/411122b0b90de65cd8ed1ac0ca89667522014077).
  Its tarball contains the MIT license, executable ESM entries and matching declarations for `.`, `/node` and `/vitest`.
  No library source is vendored here.
- The subsequently inspected repository main, [`67721dec`](https://github.com/MapleTechLabs/effect-prop/tree/67721deceb9b8f62249c11256201a9170e70181f),
  declares version 0.1.0. That version was **not published** at evaluation time; do not substitute a git dependency.
- Published peers are Effect `^4.0.6` and Vitest `^4.0.0`, matching this workspace's Effect 4.1.2 and Vitest 4.1.12.
  Node 24.11.1 also satisfies its `>=20.19.0` engine. The dependency is exact and dev-only in thread-sidebar.

## Existing capability versus this pilot

`@effect/vitest` 4.1.2 already provides `it.prop` and `it.effect.prop` using Effect Schema/Arbitrary, with seed-based
reproduction, shrinking, interruption and finalizers. Basic property testing is **not missing**. No repository tests
importing fast-check/effect-prop or using `it.prop` were found in the inspected main.

The limited additional convenience evaluated here is effect-prop's structural **choice-trace** shrinker and its
**automatic on-disk regression corpus**. A minimized failing input can be committed and replayed before later random
searches without manually transcribing it into another example test. Native property testing remains a valid, lighter
alternative; this one pilot does not justify adopting another framework repository-wide.

## One proof, independent oracle

`auto-settle-scan.prop.test.ts` generates acyclic forests of 1–32 sessions, each idle, running, waiting for an answer
or holding a background job. It checks that automatic settle requests protect exactly the ancestors of workers,
including when the listing order is reversed. All other policy exclusions are deliberately absent.

The oracle walks **upward from workers**; production walks **downward from the requested ancestor**. This is not an
assertion that an implementation agrees with itself. Existing hand-written auto-settle tests cover direct parent/child
examples; the property adds branching/depth/order combinations and also checks idle trees are not overprotected.

Bounds: seed `157660282`, 250 generated cases, 500 shrink candidates and a 10-second test timeout. The corpus holds one
minimized synthetic case, no user/session data. No V8 coverage collector or runtime performance assertion is involved.

### Mutation receipt

In this isolated workspace only, removing the `requestOutcome` working-subtree guard made the property fail. It shrank
in four steps to an idle parent with one running child:

```json
[
  { "parent": 0, "work": 0 },
  { "parent": 0, "work": 1 }
]
```

That is the sole retained corpus case. The guard was restored byte-for-byte; no production source change is part of the
patch. The normal implementation passes the saved case plus the generated inputs. This demonstrates a caught safety
regression, **not a newly discovered production bug**.

```sh
pnpm --dir plugins/@dshfiles/thread-sidebar exec vitest run src/auto-settle-scan.prop.test.ts src/settled-threads.test.ts
PROP_REPLAY=p1.1.0.0.1.0.1.0 pnpm --dir plugins/@dshfiles/thread-sidebar exec vitest run src/auto-settle-scan.prop.test.ts
pnpm --dir plugins/@dshfiles/thread-sidebar typecheck
```

Keep generator shape and pinned library version with replay tokens; inspect/re-minimize corpus entries when either
changes. Corpus updates are reviewed source, not an invitation to commit arbitrary generated output.

## Other possible uses, not implemented

1. Restart/settle cancellation sequences: resource finalizers and state cleanup, entirely on isolated test clocks.
2. Settled-state mutations: timestamps remain attached only to settled ids, first-settle time survives repeat operations.

Use native `it.effect.prop`/`it.prop` first for those unless trace shrinking or persistent corpora provide a concrete
benefit. No runtime/profile/provider/security changes or broad migration are proposed.
