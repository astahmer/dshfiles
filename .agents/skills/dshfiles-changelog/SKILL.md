---
name: dshfiles-changelog
description: Write a short product update for Codinglab when someone asks for a dshfiles topo, changelog, or what changed since the last recap or cut.
---

# dshfiles changelog

Describe the product, not the maintenance work. What can people use now, what's taking shape, and what's still missing?

## Get the delta

- For “since last time”, use the actual last topo's cut and reported states. Freeze the new cut at the start, convert the bounds to UTC in code, and compare `(start, end]`. Clarify ambiguous bounds. Label later updates separately; don't count old merges as new.
- Reuse the request ledger, receipts and one batch of worker updates. Keep the main thread available. Don't relaunch audits, builds, benchmarks or long source reads for a topo; route substantive follow-ups to workers.
- Check only what you'll say: read current GitHub default-branch history and PR `mergedAt` for landings, PR readback for state, and the required check on the exact revision for readiness. Stay read-only. Say what isn't verified if it changes the takeaway.

## Write the topo

- One short message. Start with the covered period and timezone. Use **Fait**, **Commencé**, **Manque** as short section labels when useful; skip empty sections and don't add a TL;DR. Aim for 5–8 one-line bullets by default, fewer for a small delta.
- One benefit or state per bullet, in plain language. Link the actual PR, issue or request on the thing people care about. Group related changes when that makes the answer faster to read.
- **Fait**: what people can now do, or what was actually finished. Merged isn't deployed. **Commencé**: the proposed benefit, not yet available. **Manque**: what's not done or not verified; ask the actual decision if someone needs to make it.
- Translate technical status, don't hide it: “code approved, not ready to merge”, not “green” when required checks fail; “tested offline, not in real use”, not “proven faster”. If needed, say no real model calls _in this benchmark_, not no LLM activity at all. A fallback isn't a fix for the original bug.
- For a complete recap, account for each real request once; fold pings into it. Keep the message brief and link the full ledger in an audience-accessible artifact rather than splitting into several posts. Keep proof, technical internals, test counts, hashes, job IDs and machine stats in the audit unless asked. Never expose private receipts. No preamble, filler or sign-off.
