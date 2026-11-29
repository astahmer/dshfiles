# Child completion guard validation — 2026-11-29

PR: https://github.com/astahmer/dshfiles/pull/357

Production source tested: `008f9fea4368fbdbc92ea9f53ad795dba1d93e88`, based on
`cd76f7b6ff2099d8881a0c70d166a4c99d185da5`. The follow-up changes no production
source: it removes one unused test-only type import found by external lint and
records the fresh validation. The Host-loop tests and typecheck were rerun after
that removal.

## Counterfactual

Three historical completed audit, reviewer and approval-wait answers each produced
`resume` against the unchanged upstream guard. After removing lexical completion
inference, all three produce `not-hand-back`. This demonstrates **3 → 0 wrong
resume verdicts for those fixtures**, not an estimate of productivity or overall
false-positive rate. The parent still judges whether a nonempty result completes
its task; genuine textual hand-backs are deliberately returned as well.

## Fresh local validation

Run in the managed isolated topic workspace with Node 24.11.1. The previously
missing local supplier artifacts were restored/built through the declared Turbo
closure, without cherry-picking supplier repairs or changing strictness flags.

| Command | Result |
| --- | --- |
| `pnpm exec turbo run build --filter=@dshfiles/tool-subagent --concurrency=2` | PASS; 7 tasks, 4 cache restores, 3 executed; 5.954 s. Producer bundle freshly built. |
| `pnpm --dir plugins/@dshfiles/tool-subagent exec vitest run src/child-turn-guard.test.ts src/child-turn-guard-completion.test.ts` | PASS; existing real-loop suite collected **11/11**, historical/control suite **4/4**, **15 total**. |
| `pnpm --dir plugins/@dshfiles/tool-subagent typecheck` | PASS, no diagnostics. |
| `node --input-type=module -e 'await import("./plugins/@dshfiles/tool-subagent/dist/index.js")'` | PASS; built Host bundle imports. |
| `pnpm --dir tooling/dshx run features:check` | PASS; catalog, evidence and telemetry validation. Does not execute all referenced tests. |
| `node scripts/native-fork-diff.mjs tool-subagent` | PASS; undeclared, staleDelta, missing, added and staleAdded all empty. |
| Focused `oxlint` and `oxfmt --check` over changed guard/native TypeScript files | PASS; no lint errors or warnings. |

The real-loop tests instantiate Host services, the real agent loop and spawn
backend. Their `ScriptedModel` is a fake LLM adapter: **no provider/model I/O or
paid evaluation**. Cases include unchanged answer delivery, duplicate guard
instances sharing the silent-quit budget, budget exhaustion, file-change/commit
suppression and the disabled guard.

The narrow build closure also restores/builds dshx, setup-ui, create-dshx,
session-log-window, shared-runtime and session-controller as declared prerequisites;
it is not an all-plugin build. Existing cached setup-ui bundle warnings and the
producer's prerelease-compatibility warning remain warnings, not hidden failures.

## Boundaries

No live profile installation, restart, runtime census, browser interaction, core
patch, permissions change or live deployment. The Host remains unchanged until a
separately authorized deployment/restart. Local proof does **not** imply external
CI is green or authorize a merge. The parent owns final CI/review/merge judgment.

Raw local logs are kept under ignored `output/self-improve/`:
`build-validation.log`, `guard-host-validation.log`,
`producer-typecheck-validation.log`, `host-import-validation.log`,
`feature-catalog-validation.log`, `native-provenance-validation.json`,
`focused-lint-validation.log`, `format-validation.log`.

External CI on the original `008f9fea` head was red (lint, types, inventory and
unit shards). The captured lint job named three errors: an unrelated preflight
benchmark `finally`, the now-removed unused test import, and an unrelated Gitea
Effect-loop finding. This follow-up repairs only its own unused import. It does
not claim the other external failures are resolved; inspect checks for the new
head before any merge.
