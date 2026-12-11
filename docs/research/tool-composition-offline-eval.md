# Tool discovery vs checked-in composition: offline eval

Can one prewritten composition reuse DSH's tool pipeline and preserve the answer while keeping irrelevant intermediate output out of the model conversation? This fixture evaluates that narrow question. It does not compare how well real models discover tools or write compositions.

## Reproduce

In a prepared checkout with the pinned Node, frozen dependencies and the normal built `@dshfiles/dshx` / `create-dshx` development artifacts:

```sh
pnpm --dir plugins/@dshfiles/tool-search exec tsc -p bench/tsconfig.json --noEmit
pnpm --dir plugins/@dshfiles/tool-search exec vitest run bench/composition.test.ts
```

The [fixture](../../plugins/@dshfiles/tool-search/bench/composition.test.ts) follows the [offline AgentLoop preflight](thread-subagent-context-preflight.md). Both arms mount the owned AgentLoop source, real tool-search Host (default cache-safe behavior), installed tool pipeline and native tool deadline policy, with a separate in-memory Session per arm and case. A capped local `LlmAdapter` emits scripted steps and reads actual tool results to choose the next action and the final answer. It is the only adapter; no provider transport, approval UI, or real tool is installed. A rejecting `fetch` spy is asserted to see zero calls.

- **Discovery:** the adapter calls `tool_search`, checks the returned schema, then invokes each deferred fixture tool through `tool_call`. The second call's SKU comes from the first result.
- **Composed:** the adapter calls `fixture_quote`, a checked-in function that accepts no code, tool names or arguments from a caller. It dispatches sequentially through `ToolExecutionPipeline`, forwarding the owning agent, the admitted step tool set, the parent/root call identity and the caller signal. It extracts the same SKU and keeps only the quote in its outward result. The existing discovery/proxy declarations stay exposed in this arm, so the measurement counts the extra wrapper schema as well.

Neither arm invokes fixture bodies directly or substitutes for the native execution policy pipeline. The tests observe a deny at `tools/pre-execute`, a real registry scope exclusion, and the installed timeout wrapper. They do not exercise an approval prompt, an external sandbox, an arbitrary-JavaScript runtime, or an untrusted program. No production code, settings or deployment changes are proposed.

## Cases and observations

The [corpus](../../plugins/@dshfiles/tool-search/bench/composition-corpus.ts) uses the same task and inputs in each pair. Every pair checks the answer or turn end, the exact fixture body/argument order, and the number of outer calls. Negative cases assert that the price call never starts; denial and foreign scope run **zero** fixture bodies. The foreign tool is real in the _other_ in-memory agent's scope, but the calling agent never sees or runs it. Both timeout paths observe the tool's signal and the native `TOOL_TIMEOUT` code; user cancellation aborts the turn and does not roll back work that already happened.

| Case                                       | Scripted adapter requests, discovery → composed | Outer tool calls | Fixture body calls (each arm) | Logged tool content JSON bytes |
| ------------------------------------------ | ----------------------------------------------: | ---------------: | ----------------------------: | -----------------------------: |
| Dependent lookup + recall on the next turn |                                           6 → 3 |            4 → 1 |                             2 |                     2,793 → 39 |
| Target throws                              |                                           3 → 2 |            2 → 1 |                             1 |                       346 → 53 |
| Pre-execute policy denies                  |                                           3 → 2 |            2 → 1 |                             0 |                       361 → 68 |
| Tool belongs to another agent's scope      |                                           3 → 2 |            2 → 1 |                             0 |                       424 → 72 |
| Native tool deadline expires               |                                           3 → 2 |            2 → 1 |                             1 |                       357 → 64 |
| User cancels after the offer starts        |                                           2 → 1 |            2 → 1 |                             1 |                       342 → 49 |

The answer (`PRICE=EUR 17`) is recorded and replayed on the recall turn in both arms. The long offer notes are visible in the discovery arm's logged tool output and later adapter input, but absent from both in the composed arm. This does not prove deletion from diagnostics, traces, or other storage.

Observed declared schema JSON per adapter request: **1,057 B** for `tool_call` and `tool_search` together versus **1,234 B** with `fixture_quote` added. The JSON also reports every request's UTF-8 `{tools,messages,system}` bytes (success + recall totals **26,686 B → 6,281 B** in the sample), and nested policy checks separately from outer calls and tool bodies. Call counts are consequences of the written scripts, not observed model decisions. The baseline deliberately discovers each target separately; grouped discovery, reuse of previously learned schemas, direct-name calls, and other model strategies can change the comparison. The fixture starts with one known flow and does not model the discovery or authoring cost of a composition.

Each pair prints a single wall-clock sample, from first follow-up to idle after the final task/recall; it includes local loop and fixture work, including any synthetic tool deadline, but excludes setup/teardown. It is diagnostic only: no timing assertion, statistical claim, provider HTTP measurement, model quality result, token count, cache result, or estimate of savings. **Zero external model calls**; usage, estimated cost, and actual bill are `null`.

## Provenance

Idea only: [Joel Hooks' post](https://x.com/joelhooks/status/2126027246142157081) and [Kody's compact search / Code Mode surface](https://github.com/kody-hq/kody/tree/d84eb87d325256a0259e9c96402aba3e13d2b44e). At that pin, [Kody's license](https://github.com/kody-hq/kody/blob/d84eb87d325256a0259e9c96402aba3e13d2b44e/LICENSE) is a restricted, modified Functional Source License, `LicenseRef-Kody-FSL-1.1-ALv2-Personal`, not unrestricted open source. No Kody source, fixtures or dependencies are copied or vendored. This is an independent test using DSH's already supported tool contracts.
