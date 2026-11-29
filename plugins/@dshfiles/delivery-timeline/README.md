# Delivery timeline

![Delivery timeline with fixture data](docs/screenshots/delivery-timeline-desktop.png)

![Delivery timeline at 390 px](docs/screenshots/delivery-timeline-mobile.png)

A read-only view of open GitHub PRs and their recent GitHub Actions runs, with
explicit DSH thread links and source timestamps. It never merges, pushes, reruns
checks, prompts agents, reads transcripts, estimates completion or claims a
commit is deployed.

## First use

Install the `@dshfiles/delivery-timeline` Cordis bundle in a chosen profile. It
is not enabled in the shared web profile by this change. Open **Delivery
timeline** from the view chooser/sidebar or **Open Delivery timeline** in the
command palette; enter `owner/repository` and choose
**Read repository**. Install and authenticate `gh` on the Host with repository
read access (`gh auth status`). The plugin uses that existing CLI authentication;
it stores no token and creates no tunnel or webhook.

The view reads the newest 30 open PRs and 100 recent repository Actions runs.
The coverage notice is deliberate: missing runs never mean checks passed.
Non-Actions status/check providers, GitLab and enterprise GitHub are outside
this first capability. Historical runs are matched by explicit PR number in the
repository-scoped response or exact head SHA, never by branch-name guesses.
Each workflow's freshest current-head attempt determines its failure signal:
`run_attempt` orders attempts of the same run, then `updated_at` and attempt
start time order observed activity, before creation/id tie-breakers. A rerun
keeps its original run id and creation time, so neither alone establishes
freshness. Different-SHA runs remain history only; a different SHA can be a
test-merge ref, not necessarily an older head. Test-merge identity support is
unverified; the view does not infer current-head success or failure from it.
GitHub CLI projects only the modeled fields with fixed `--jq` expressions before
Host collection; the 2 MB output bound and command timeouts still apply.

**No explicitly linked DSH thread running** means exactly that, not “no agent
anywhere is fixing it.” Link threads through the existing Pull requests plugin.
An unavailable provider or a linked thread absent from the bounded activity read
is **unknown**, not idle. Draft PRs do not raise unattended-failure attention.
External Conductor/Claude/OpenCode sessions are not scanned.

## State and interface ownership

- This plugin owns its view, typed `delivery-timeline` snapshot API, GitHub read
  adapter and pure derived model. Host state is not fabricated in the browser.
- Pull requests remains the authority for PR/thread links; the timeline calls
  `pullRequestApi.list`. It never stores or edits a second link database.
- Session controller owns activity; the timeline uses `sessionsApi.list`, never
  transcript or filesystem scraping. These providers may be absent: GitHub
  history still renders and the attribution status explains what is unknown.
- No reverse dependency is introduced. The consumer owns the timeline schema;
  the GitHub adapter fills it. One internal adapter is enough for this scope.
- Repository input belongs to each mounted view. Query data is keyed by exact
  repository. Mounted views with query observers refresh once a minute; an
  inactive but still mounted tab can keep polling. Failed refreshes keep prior
  data marked stale with recovery. Closing/unmounting the view removes its
  observer and stops its polling.
- Native thread opening retains the controller's normal permissions. API/tool
  calls use the same dshx dispatch path. No new mutations are exposed.

Agent parity: `delivery_timeline_read { repository: "owner/repository" }` calls
the same Host snapshot operation. Source success timestamps, limited coverage
and unknown activity are included in its result.

## Privacy and cost

Each refresh runs two bounded read-only GitHub CLI commands and reads existing
link/activity APIs. It spends no model tokens and makes no background calls
while the plugin view has no observers (apart from explicit agent API calls).
PR titles and link/session metadata may be private: do not publish their output
without authorization. Responses omit prompts, tool arguments and credentials.
The process unit emits `delivery timeline github read`; dshx automatically
traces API dispatch and agent calls. Errors offer CLI/auth/access/rate-limit
recovery and never echo CLI stderr or token values.

## Provenance and research receipt

Independent implementation, not vendored or translated Inflight source.
The requested [Aryan post](https://x.com/aryanranderiya/status/2126516650849845722)
links [Inflight](https://github.com/theexperiencecompany/inflight). Its inspected
[source snapshot](https://github.com/theexperiencecompany/inflight/tree/55f9859add5a5e968b5af95940d7ab7524abef64)
has no declared license (`license: null` in GitHub metadata, no LICENSE file in
the tree). Public availability is not copying permission. The source's
[assembler](https://github.com/theexperiencecompany/inflight/blob/55f9859add5a5e968b5af95940d7ab7524abef64/collector/assemble.ts)
also binds a particular repository, `master`, and deployment job patterns;
those assumptions are not adopted. This implementation derives only the
requested PR/Actions/DSH-link outcome against supported DSH contracts.

Other references researched before choosing this bounded build:

| Post                                                         | Actual subject                                                                                                                     | Disposition against upstream inspected 29 November 2026                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Julius](https://x.com/jullerino/status/2126008211417510213) | T3 Mobile 2.4: tunneled localhost previews, mobile issues, selected-reply citations, ten languages and launch-data reduction claim | Existing preview/phone access/backlog/selection annotation overlap. Investigate phone-localhost reachability separately; do not duplicate these features or treat vendor percentages as DSH measurements.                                                                                                                                       |
| [bread](https://x.com/bread_/status/2125965659255554501)     | Loupe terminal agent dashboard, failures, telemetry and storage                                                                    | Extend existing traces/Observe attention summaries rather than import a T3 database reader. [Loupe](https://github.com/0xBreadguy/loupe/tree/96ab60e48313971357a2c7785f58401f8b7ab0c3) is MIT; Rust core/presenter separation is useful inspiration, not a DSH adapter.                                                                         |
| [Joel](https://x.com/joelhooks/status/2126027246142157081)   | Kody compact MCP search plus Code Mode execute                                                                                     | DSH already has tool-search plus policy-preserving tool_call. Defer a replacement until controlled before/after proof. [Kody README](https://github.com/kody-hq/kody/blob/d84eb87d325256a0259e9c96402aba3e13d2b44e/README.md#license) describes restricted source-available modified FSL, despite the post calling it OSS. No Kody code copied. |

The broader reference feature sets (queue forecasting, job ETAs, production SHA,
external agent database readers) are deliberately not shipped or shown as
placeholder capabilities here. Future independent providers need explicit
contracts and fresh verification, not inferred success.

## Focused verification

Run this package's `typecheck`, `test` and `build`, then import-check its built
Host entry. The tests cover explicit URL ownership, unavailable/truncated
activity, newer successful runs and older failures, drafts/cancellation,
bounded history, repository validation and a recorded process-read span with
fake JSON commands. No real GitHub credentials are needed for tests.
