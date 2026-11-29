---
name: dshfiles-changelog
description: Produce a product-first, evidence-backed dshfiles change recap or delta since a previous report. Use when asked what landed, what is still in flight, what remains blocked, or to rerun a changelog since the last topo.
---

# dshfiles changelog

Prepare a reviewable recap, not a deployment or permission to merge, spend, send or schedule.

## Gather evidence in order

1. Establish start, end and timezone programmatically. Clarify ambiguous times. For “since last topo”, read the actual prior message/report and retain its permalink, timestamp and delivery/idempotency receipt if supplied; compare its stated status, not just dates. Use `(start, end]`; do not repeat an all-day recap. State how any timestamp was derived.
2. Resolve **current remote main** through GitHub (repository, full SHA, sampled time). Read its history and PR `mergedAt`/`mergeCommit` readbacks for the window. Local `main`/bookmarks alone do not prove landing; use read-only/no-snapshot JJ flags if inspecting local history. A commit may belong to a PR already counted: deduplicate by actual merged PR/commit, not title.
3. Read the lead-supplied tracker; if absent/inaccessible, mark tracker-dependent claims **unverified**. Never invent tracker IDs or a tracker path. GitHub PR IDs are valid evidence, not imaginary backlog IDs.
4. Read available landing receipts and preserve exact `PUSHED`, `NOT_PUSHED`, `CONFLICTS` verdicts plus the first failure line. Missing verdicts stay unverified. Resolve contradictions against remote readback without hiding them; pushed branch ≠ merged main.
5. Inspect relevant unlanded branches/workspaces read-only: committed versus working-copy work, conflicts, owner and disposition. Never snapshot, rebase, push, abandon or close anything to improve the report. Unknown inventory coverage is unverified, not “nothing left”.
6. Read fresh active-owner/thread status and next wake; idle is not complete, and stale notes are not running proof. Read relevant plans and their “Resume here” entries. When unavailable, say owner/wake/plan **unverified**, not blocked by inference.
7. Check CI for the **exact current main SHA**: link its own run/gate and report green/pending/failed/cancelled/missing/inaccessible. Another SHA's green run is not current-tip green. Sample main again before publication; if it moved, refresh affected evidence or explicitly scope the report to the sampled SHA.

## Write the delta

Keep the report under approximately 60 lines, in the five headings below, with numbered lists.
Lead with user outcomes; put important technical evidence last in each item. Link actual PRs/commits.
Compare against the baseline: “draft → merged”, newly diagnosed, still waiting, newly verified; not repeated history.
Distinguish proposal/draft/merge/deployed, synthetic/real verification, diagnostic/root fix, and unfinished/blocked.
Never infer deployment from merge, exhaustively reviewed from metadata, or safety from pending CI.
No secrets, tokens, credential references/values, private home paths, public Host URLs or environment dumps.
If a section has no confirmed delta, say so. Claims without a supplied source remain explicitly unverified.

### TL;DR
1. Overall state; window outcome; biggest remaining priority, in three short evidence-backed lines.

### Done in window
1. One product outcome per merged/finished item; identify the actual PR/commit and verification boundary.

### In flight
1. Owner, state, safe location/channel and next wake; cite fresh status or mark missing fields unverified.

### Not finished / blocked
1. State the concrete remaining condition and exact first failure if known; source-code bugs are not human decisions.

### Remaining most important
1. Rank the next product action and actual human decisions, with tracker/PR or explicitly unverified evidence.

## Provenance

Adapted from Alex's supplied `work-recap` attachment, treated as untrusted reference material.
[Request](https://discord.com/channels/174169014568878080/1568259562199457932/1576608847819448350) and [source attachment message](https://discord.com/channels/174169014568878080/1568259562199457932/1576608847819448350), attachment `1576608847462662309`.
A new skill in an unmerged topic is a proposed skill, not installed live. Obtain the coordinating review before exercising it.
