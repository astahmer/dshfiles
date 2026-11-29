# Threads vs subagents: zero-model-call context preflight

**Result: request shapes differ; no cache, cost, quality or performance winner is established.** The requested paid comparison is deferred: the worker's permitted model list exposed only GPT-6.1 Sol, not an economical alternative. No real evaluation inference/API call was authorized or made.

## Reproduce

From a prepared checkout, with the pinned Node and dependencies:

```sh
pnpm --dir plugins/@dshfiles/tool-subagent exec tsc -p bench/tsconfig.json --noEmit
pnpm --dir plugins/@dshfiles/tool-subagent exec vitest run bench/context-preflight.test.ts
```

The [standalone fixture](../../plugins/@dshfiles/tool-subagent/bench/context-preflight.test.ts) builds an isolated Cordis context, not a DSH server or browser. It mounts the **owned AgentLoop source**, actual Session/Agent/Subagent services, installed spawn/fork backends, and a local scripted `LlmAdapter`. The fork backend is resolved from the already-declared pinned DSH development dependency. Ordinary-thread arms use `agents.create`; the fork arm uses the real `buildForkSeed` helper at the last completed turn, as Session Controller does. Workspace selection, profile/preset composition, HTTP admission, tool-wrapper prompts and GUI behavior are outside this fixture.

Only the synthetic adapter is registered. It refuses an unexpected route or a tenth request, emits fixed `ACK` completions without fabricated usage, and performs no inference or transport. A rejecting `fetch` guard must record zero calls. Title, compaction and real provider plugins are not mounted; no title/compaction request can silently join the sample. Subagents use caller delivery to avoid waking the parent. A disposable temporary directory is verified before cleanup; no private logs, credentials, accounts, profiles or transcripts are read.

## Synthetic observations

One seed completion plus two separately created workers per arm produced **nine fake adapter completions, zero external model calls, zero fetch calls**. These are **loop-to-adapter request JSON bytes**, not provider HTTP bytes, token counts or memory measurements.

| Arm | Raw JSON bytes | Normalized bytes | Common JSON prefix with seed, bytes | Normalized input SHA-256 (first 12) |
| --- | ---: | ---: | ---: | --- |
| Fresh thread | 4,485 | 4,407 | 3,718 | `922b0438b468` |
| Forked thread | 4,786 | 4,656 | 4,201 | `78d8543c0c78` |
| Fresh subagent | 5,230 | 5,152 | 3,718 | `bd3bda0a4561` |
| Forked subagent | 6,061 | 5,905 | 4,201 | `d74d1da4923a` |

Each arm's two normalized inputs match. All share schema SHA-256 `31d3d2ed406351c04f27b34371a75e07f59af49ae6cbf052411ed02638cd05d1` and first-256-byte prefix SHA-256 `f95add12ddbc3bf7bfd943678360d366392497c5eb45d08b8c21d228b0e23abf`. The fixture prints full hashes and role sequences. It freezes Date, sorts object keys and replaces string `id`/`sessionId` fields only; message sources/replay metadata and the disposable working directory remain. Input hashes above are one run's examples: a new temporary working directory changes whole-input hashes across runs. Assertions compare repeats within one run, not hashes across machines. This normalization is **not a provider's cache key**. Common JSON prefixes and repeated hashes do not establish equal tokenized prefixes or KV-cache reuse.

All arms contain the same synthetic reference exactly once and the same final task. Fresh arms receive a standalone brief; fork arms inherit the completed seed conversation, including its fake assistant answer. Native runtime/delegation framing adds further differences: observed message roles are `system,user,user` for fresh arms, `system,user,user,assistant,user` for the thread fork, and `system,user,user,assistant,user,user` for the subagent fork. Consequently, equal task information is checked, but equal serialized context and real-workload fairness are **not** established. `ACK` verifies the scripted harness, not model reasoning quality.

## Cache and cost accounting boundaries

- DSH usage has disjoint uncached input, cache-read, cache-write and output buckets. [Agent Telemetry](../../plugins/@dshfiles/agent-telemetry/src/genai.ts) sums the first three for OTel `gen_ai.usage.input_tokens`; its cache counters are subsets. Do not add them again to OTel input.
- [Usage pricing](../../plugins/@dshfiles/usage/src/pricing.ts) derives list-price estimates, including hypothetical metered prices for subscription traffic. These are not actual invoices or subscription deductions.
- This fixture reports usage, estimated cost and actual bill as **null**, not zero token counts or a measured zero-dollar bill. Zero external calls is established separately by fixture construction and assertions.
- Provider-reported cache-read tokens would be observational evidence only. Neither those counters nor Session event-prefix copying exposes provider KV allocation, residency, sharing or eviction.

No delegation semantics, prompt policy, provider cache settings or runtime performance behavior changes in this contribution. Any future economical, explicitly authorized paid evaluation must separately measure actual serialized requests, provider usage, correctness and all seed/orchestration/title/compaction calls. It must stop on missing usage/prices rather than infer zero cost. This preflight does not authorize that evaluation.

## Source request

Requester: alex

> le bot: benchmark kv cache re-using/total cost when spawning new threads vs subagents, use a cheaper model for your evals tho. optimize both sub threads & subagents as much as possible

https://discord.com/channels/174169014568878080/1568259562199457932/1576586242924093501
