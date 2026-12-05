---
name: live-performance-audit
description: Measure where a slow DSH interaction (thread switch, New thread, any request over 250 ms) actually spends its time on the live Host and browser, then fix it at the owner — usually an owned plugin or a fork of the native Loader row, not a new plugin or a core patch. Use before planning any performance work, whenever the user reports seconds-long requests or a laggy GUI, and to prove a fix with before/after numbers.
---

# Live performance audit

Static audits, scratch fixtures and request logs alone have repeatedly produced the wrong plan here (new helper
plugins, "core fork needed"). Start from the live GUI, attribute every millisecond, then fix the owner. The budget is
250 ms per interaction and per request on a Host that is not stalled.

## 1. Measure the live instance (read-only, no restart)

Start with stored `host event-loop stall` spans from the Host's timer-drift probe and a cheap loopback HTTP
baseline. `host-lag.mjs` measures RPC round-trip time, not Node event-loop delay; a slow handler or transport
can produce a slow round trip on an otherwise responsive loop. Use the span's actual drift and time overlap to
separate them. Check machine headroom and postpone measurements when a build or E2E run is active.

```sh
S=.agents/skills/live-performance-audit/scripts
node $S/host-lag.mjs 60
# On Linux only, after notifying the user, verifying the exact live PID and listener, and checking headroom:
node $S/host-cpu-profile.mjs --pid "$DSH_HOST_PID" --web-port "$DSH_WEB_PORT" --seconds 60
```

The CPU probe refuses configured or occupied inspectors. It pins the process identity across the signal, checks
loopback socket ownership and confirms the PID through CDP before sampling. It prints aggregate package time
and sampler delay, not raw frames or a `.cpuprofile`. Never attach to a different or already-open inspector to
work around a refusal. If another client appears during sampling, the probe detaches instead of closing their inspector.

For a browser load, use the guarded metadata census on Linux. It uses isolated headless Chrome and a tmpfs
browser profile, not the user's desktop or browser profile. It retains no URLs, headers, bodies, DOM text,
WebSocket frames, screenshots or raw profiles. It denies unlisted routes, external requests and WebSockets in the
measured page. For each `--read-api`, verify the *served* contract is read-only. Never enable routes that restore
private Threads, acknowledge attention, write state, reach paid services, or submit input. Don't run a live browser
scenario if it can't be kept within that scope. Thread switches can acknowledge attention; test them on synthetic data.

```sh
# Keep the launch URL in LAUNCH_URL or the verified runtime file; never put it on the command line.
node $S/har-capture.mjs --origin "$DSH_ORIGIN" --chrome "$CHROME" --seconds 10 --out "$SCRATCH/census.json"
node $S/reload-probe.mjs --origin "$DSH_ORIGIN" --chrome "$CHROME" --count 2
# Synthetic scratch only; repeat --read-api for each verified read route required by the fixture.
node $S/switch-probe.mjs --origin "$SCRATCH_ORIGIN" --chrome "$CHROME" --count 3 --read-api /api/session/page
PERF_TEST_CHROME="$CHROME" PERF_TEST_INSPECTOR=1 node --test $S/har-capture.test.mjs $S/har-summary.test.mjs
```

The historical `har-capture.mjs` entry point now emits `dsh-browser-census/v1` JSON, not HAR. Read `phases` in
that JSON directly; `har-summary.mjs` is only for existing, sanitized `.har` inputs. Use `forwardedCalls` for counts
by declared API route, including permitted batch entries, and `api` for HTTP-level timing and sizes. There are no
per-call response bytes, body-level duplicate counts, initiator stacks or raw snapshots in the new schema. A
reload under interception is not a warm-cache benchmark, and a blocked required route makes the result a partial
load, not a production interactive baseline. Compare the same allowlist, browser build and workload in both runs.

Use the pinned [Strobe bench](../../../tooling/dshx/bench/strobe/README.md) for frontend interaction timings on
synthetic scratch data. The older `phone-switch-probe.mjs`, raw frame decoder and probes below are **scratch-only**;
do not run them against private histories.

The residency probe is scratch-only (it snapshots the page heap and refuses the live origin): it visits sidebar threads
like a long-lived tab, then reports the Session Controller's resident instances by retain source, open `session/follow`
streams, page heap after GC and what one reconnect sends. `ASIDE=1` also opens each visited thread's next row in the
side panel, which is what makes keep-mounted bodies accumulate.

```sh
LAUNCH_URL=<scratch launch url> ASIDE=1 node $S/session-residency-probe.mjs 14
```

A long-lived tab and the client work each switch repeats, also scratch-only. Seed representative threads first (copying
private logs needs the person's authorization; the copy and what it yields stay out of the repository), then switch
through the same ids before and after a fix:

```sh
STATE=$TMPDIR/dshx-dev/<name>/state.json
node $S/seed-session-logs.mjs --from ~/.dsh/sessions/--<project>-- --source-cwd <project dir the logs recorded> \
  --home "$(node -p "require('$STATE').home")" --project "$(node -p "require('$STATE').project.path")" > $SCRATCH/ids.txt
export LAUNCH_URL="$(node -p "require('$STATE').launchUrl")" IDS=$SCRATCH/ids.txt
node $S/registry-churn-probe.mjs 10                 # dshx registry notifications, entry writes, Workbench replacements
OUT=$SCRATCH/heap node $S/long-tab-heap-probe.mjs   # 2 × 40 switches, settle, GC: heap, DOM, POSTs, heap snapshot
node --max-old-space-size=4096 $S/heap-snapshot-retainers.mjs $SCRATCH/heap/final.heapsnapshot   # who holds the bytes
```

An unchanged palette, slot or panel list writes nothing on a switch. Entry writes that grow with the switch count name
an effect whose inputs change identity while their content does not.

Use Node from `.node-version`. Discover the actual live URL/profile rather than assuming a particular port.
The probes accept `LAUNCH_URL`; keep that token-bearing value in private process configuration and out of logs/source.
The profiler attaches to the live process without restarting it; tell the user before
attaching. Never measure while a build or e2e run of yours loads the machine, and check `uptime`: a load average far
above the core count (leaked `dshx-boot` scratch Hosts, editor jj servers) inflates every number.

## 2. Classify each cost

| Signal                         | Meaning                                                        | Where to look                                              |
| ------------------------------ | -------------------------------------------------------------- | ---------------------------------------------------------- |
| Host timer drift ≫ 250 ms      | Host callback execution delayed (also check machine load)      | stored stall overlaps, then verified CPU package totals   |
| HTTP pre-send ≫ TTFB           | possible queue or connection setup delay                      | compare same browser workload, connection and trace data  |
| large counts of HTTP bytes     | payload                                                        | bytes per method; synthetic fixture for deeper inspection |
| long tasks, large `dom=`       | rendering on the main thread                                   | DOM nodes per row (`row.getElementsByTagName('*').length`) |

## 3. Fix at the owner

- **Owned plugin**: fix it there with a regression test that fails without the fix.
- **Native client package** (transcript, composer, …): fork the Loader row as an owned plugin — vendored
  byte-identical, small recorded delta, stock row disabled in the bundle patch. `@dshfiles/rich-composer` and
  `@dshfiles/chat` are the precedents; see [native plugin overrides](../../../docs/native-plugin-overrides.md). This
  is the supported route, not a core patch, and it is often the only real fix.
- **Host core** (`session/follow`, `session/list`, settings services): record a row in
  [`plans/dsh-host-gaps.md`](../../../plans/dsh-host-gaps.md) with the measured numbers. Never patch core.

## Traps found so far

- dshx `SettingsScope.get()` called `settings.describe()`, which recomposes the profile from disk; plugins read
  settings per Session event (12 % of Host CPU). Cached on the Loader entry identities.
- Input-trigger sources with `warm()` prefetch their catalog on every composer mount, i.e. every thread switch.
- `refetchOnMount: 'always'` or a default stale time on queries mounted by the composer refetch per switch.
- Collapsed transcript groups kept every row mounted (hidden, for browser find): 42k DOM nodes per thread.
- `session/follow` sends provider replay state (thinking signatures) twice per assistant message: 65 % of the bytes
  on Anthropic threads.
- `session/follow` sent `replayState.blocks` (thinking signatures) twice per assistant message, and `session/list`
  decompressed every cold Session log per call; both are fixed in the `@dshfiles/session-controller` fork.
- Every jj spawn loads the repository view (80–340 ms on a store with dozens of workspaces): key `--ignore-working-copy`
  reads on the store's `op_heads/heads` listing instead of a clock.
- An auto-load sentinel at the top of a transcript of collapsed Turns stays in range page after page; gate it on the
  reader leaving the tail.
- Scratch `dshx dev up` profiles do not reproduce private live data or user-layer patches. If representative
  transcript/profile data is necessary, obtain explicit authorization for a private isolated copy, verify the
  raw-core launcher's environment isolation, and keep that copy and its evidence out of the repository. Never
  assume APFS clone support or that a local wrapper honors `HOME`/`DSH_HOME` overrides.
- The Host's "N entries did not activate … fiber state 1" line is a boot-time snapshot; rows still loading then
  usually activate. Check the browser boot graph (`window.__DSH_BOOT__`) and console for client-side failures.
- On a starved machine (load ≫ cores) the 1 ms sampler is descheduled: sample deltas reach 100–250 ms and land on
  whatever frame was on the stack, so self time per frame is noise. Check `uptime` and the delta distribution before
  trusting a single hot frame. On 2026-10-21 (load 54–82: three leaked `dshx dev up` instances plus e2e runs) a
  `session/create` took 6.5 s with no regression in `main`; the Host lagged up to 1.8 s because the machine did.
- Confirm a suspected hot path by counting it on the live Host instead of trusting the profile: a conditional
  breakpoint whose condition increments a global and returns `false` counts calls without pausing (it showed
  28 `AbortSignal.timeout` fires in 20 s, not the thousands a misread profile implied).
- A shared registry's list gets a new array on every change, including changes the reader filters out (a Workbench
  `tab/*` occurrence is replaced on each thread switch). Derive from it by content before it feeds an effect that
  registers palette actions or slots: Thread Sidebar re-added up to ~148 palette actions three times per switch that way.

Record findings and before/after tables in [`docs/performance.md`](../../../docs/performance.md).
