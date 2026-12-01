# Mistral quota body diagnostics — partial investigation

Source: [Alex's report](https://discord.com/channels/174169014568878080/1568259562199457932/1576602288917848095).

> le bot: fix le body is unusable error + p'tet merge vibe + mistral? ou pas jsp mais 1 compte peut avoir les 2 donc je pense c mieux de merge, comme claude extra credits en gros + le quota unavailable bizarre c juste que j'ai tout consume je crois sur l'api

## Evidence and limit

The reporter screenshot shows both quota tiles failing with `Body is unusable: Body has already been read`. The Vibe tile retains its earlier 55% allowance; the Mistral tile has no usable quota reading. It is not a model-turn failure.

At inspected upstream base `bcf48109b718c181a7e8b226ecdf5f65da78b041`, both quota routes use `MistralAccountModel.readUsage`. Each of its three HTTP responses is read once. `providerFetch` returns an untouched Response; its request span ends before JSON parsing. No production response-sharing/global-fetch replacement was found in this checkout. Local telemetry is receiving but contains no trace of the reporter's remote failure. Therefore **the original body-consuming owner is not proven**, and this patch is diagnostics/recovery, not a claimed root fix.

The new `ai-accounts mistral body decode` span covers reading and validating a body. It records only stage (`models`, `subscription`, `budget`), HTTP status and a bounded failure category (`already-consumed`, `unreadable`, `invalid-json`, `invalid-payload`). Bodies, URLs/paths, credentials and raw exceptions are not retained. A failed models/budget decode produces an error card; the existing last-good merge retains previous quota windows and their original timestamp. Subscription metadata stays best effort: its traced decode failure yields no plan name but never suppresses a fresh valid quota budget. An expected inaccessible budget response (403/404) remains unsupported, not zero. Unexpected budget HTTP failures (including 503) produce an error reading and retain the last good windows.

For a future Retry failure, collect the deployed commit/version and the decode stage/category or a redacted stack showing the consumer. Do not share credentials, response bodies or private home paths. No clone, extra request, automatic retry or paid provider call is introduced.

## Exhaustion and identity assessment

Explicit `usage_percentage >= 100` already yields 0% remaining for that measured bucket; API credit and Vibe & Studio allowance remain separate. Missing or unreadable billing does not establish exhaustion, and this patch adds no guessed percentage or undocumented error-code inference.

A future Mistral-family presentation could group proven-linked identities while preserving separate HTTP API and Vibe CLI/ACP routes, credential references, billing buckets and permissions. A common displayed CLI home is not verified account identity. Current quota cards expose no provider-issued identity to prove an automatic link. This patch performs no account/credential merge, creates no grouping UI, initiates no login and does not change routing.

## Source integration

This diagnostics branch incorporates [PR #355](https://github.com/astahmer/dshfiles/pull/355), head `ebb3ab727fe27ebc14ec2a7a00239bc6cba9dac9`, as a merge parent, preserving its original source and authorship. Its HTTP budget-failure classification and loopback native-fetch fixture remain unchanged. The reader conflict is resolved by keeping #355's HTTP semantics and #351's safe single-read decoding, while restoring subscription metadata as best effort. #355's own branch/PR is not rewritten.

## Focused verification

`mistral-body-decode.test.ts` supplies synthetic consumed bodies for each stage, checks redacted stage attribution and last-good retention, verifies each fresh response is read exactly once, and keeps explicit API exhaustion independent of Vibe allowance. Consumed-body tests reproduce the observed condition only; they do not identify who consumed the reporter's body. These observability assertions fail against the original reader and pass with the diagnostics patch. Fresh-budget regressions for malformed/consumed subscription metadata fail against the original diagnostics head and pass with the merged behavior: both API and Vibe quotas remain fresh. Additional fixtures cover model validation/auth precedence, 503 last-good retention and legacy 403/404 unsupported classification.
