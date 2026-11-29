# Plugin independence: chat admission, workspace adapters and ownership

## Scope and conclusion

Source audit of **astahmer/dshfiles main, a1c9af8edd9820b97d4a2a694058f1122d9fabcb**
(`#330`), fetched 29 November 2026. This is not an audit of an older fork,
installed bundles or the reporter's private profile. Community request: Discord
channel `1568259562199457932`, message `1576584295047503932`.
The screenshot's wording was supplied with the request; its failing runtime was
not accessed or reproduced. No runtime trace is available for that report.

**Chat does not inherently require jj. The optional isolation feature can take
ownership of the first send, and that feature's failure then prevents the send.**
Keep the safety refusal; move general conversation admission and scratch-folder
ownership out of the VCS implementation. Use the existing provider port rather
than inventing another generic integration bus.

This document proposes two implementation lanes. Neither is implemented here.
No live DSH changes, deployment, desktop actions or full-suite tests belong to
this audit.

## 1. Concrete dependency chain

Source call shape, not a captured runtime trace:

```text
New thread / first send
  session-controller: creates a Session with cwd + preset (no jj call)
  rich-composer: input submit
    jj-integration: window capture listener, when isolation/move applies
      preventDefault + stopImmediatePropagation
      deliverFirstSend: block source composer
        resolve destination -> isolateFirstSend -> provision
          ThreadWorkspaces -> filesystem detector
            git-only -> GitThreadWorkspaces
            jj/colocated -> JjThreadWorkspaces
            no repository via kindOf -> jj (legacy default)
          jj destination must resolve to exactly one revision
            conflicted main -> DestinationRejected -> retain draft, no send
        destination Session -> carry draft/attachments/references -> submit
        clear source only after submission
```

| Evidence | What it establishes |
| --- | --- |
| [Session creation](../plugins/@dshfiles/session-controller/src/native/agent.ts#L330-L350) | Native create resolves cwd, ownership and preset, not a bookmark. |
| [Plugin thread create/prompt](../plugins/@dshfiles/session-controller/src/sessions-host.ts#L140-L151), [create handler](../plugins/@dshfiles/session-controller/src/sessions-host.ts#L278-L310) | Host thread APIs delegate to controller; the browser interception is not a universal Host gate. |
| [Warmup](../plugins/@dshfiles/jj-integration/src/client.tsx#L875-L973) | Provisioning may start while the user writes, before clicking Send. |
| [Send interception](../plugins/@dshfiles/jj-integration/src/client.tsx#L974-L1027), [capture listeners](../plugins/@dshfiles/jj-integration/src/client.tsx#L1100-L1133) | VCS client cancels input events and owns delivery for applicable blank Sessions. |
| [Delivery](../plugins/@dshfiles/jj-integration/src/workspace-submit.ts#L140-L185) | Isolation precedes submit; failure retains source draft and releases the block, but does not send elsewhere. |
| [Conflict rejection](../plugins/@dshfiles/jj-integration/src/jj-thread-workspaces.ts#L321-L339) | Exact screenshot error exists; recovery names each candidate and a bookmark-set command. |
| [Refusal regressions](../plugins/@dshfiles/jj-integration/src/threads.integration.test.ts#L353-L386) | Tests intentionally demand repeated refusal with zero new workspace folders. These tests were read, not run here. |
| [Settings](../plugins/@dshfiles/jj-integration/src/settings.ts#L7-L22) | `isolateByDefault=false`, `autoIntegrationScope=none`; `all` also forces isolation. Cannot infer the reporter's settings. |
| [Shared-thread guard](../plugins/@dshfiles/jj-integration/src/client.tsx#L777-L800) | A blank Session inherited into another Session's managed workspace forces isolation independently of ordinary defaults. |
| [Backend selection](../plugins/@dshfiles/jj-integration/src/thread-workspaces.ts#L48-L105) | Both git and jj adapters already exist, but in one implementation package. |
| [Detector](../plugins/@dshfiles/vcs-provider-port/src/detect.ts#L7-L20), [fallback](../plugins/@dshfiles/vcs-provider-port/src/detect.ts#L63-L75) | Colocated repositories correctly prefer jj. Outside repositories, `kindOf` defaults to jj; `detect` correctly returns undefined. |

### Intentional guarantees versus coupling

- **Keep:** refusing ambiguous/conflicted destinations before creating anything.
  Choosing either revision automatically could lose the user's intended base.
  A conflicted bookmark is different from a revision with file conflicts.
- **Keep:** no silent fallback to a shared checkout after the user requested
  isolation; unique ownership, cleanup and landing rely on that boundary.
- **Keep:** draft, attachment and reference integrity, cancellation, concurrent
  first-send isolation and no automatic navigation after the user leaves.
- **Change:** a VCS plugin owns generic submit interception, draft handoff and
  no-folder conventions. The controller/browser paths do not express the same
  placement contract, and DOM capture order is an accidental extension API.
- **Change:** non-repository capability discovery must not default to jj.
  Preserve jj precedence in colocated repositories; a missing jj executable in
  a real jj repository is an unavailable adapter, not permission to use git.
- **Do not overclaim:** plain chat with isolation off is not shown to require jj.
  Missing jj is a credible failure on the jj-selected provision path, not a
  reproduced universal boot failure. A valid cwd is still a native execution
  precondition; VCS independence does not mean cwd-free tools or safe file writes.

Other entry points matter: [backlog thread start](../plugins/@dshfiles/backlog/src/thread-start.ts#L163-L175)
uses provider discovery and keeps the checkout when no provider claims it, but
requests isolation and propagates provisioning failure when one does. Test that
path separately from browser first-send and direct controller APIs.

## 2. Wider graph and god-owner risks

A dependency-free Node manifest inventory of direct `@dshfiles/*` package edges
under `plugins/@dshfiles` found **125 packages, 397 distinct edges, no directed
cycles**, including dependencies, devDependencies, peerDependencies and optionalDependencies.
This is a package graph, not proof of runtime independence: static ESM imports,
Cordis injection, API availability, profile composition and DOM events differ.
The SDK/tooling outside that directory is not included in these counts.

| Owner | Internal outgoing / incoming edges | Evidence and assessment |
| --- | --- | --- |
| backlog | 22 / 3 | [Manifest](../plugins/@dshfiles/backlog/package.json), [branch lookup](../plugins/@dshfiles/backlog/src/main-branch.ts), [project lookup](../plugins/@dshfiles/backlog/src/project-target.ts). Work-item domain pulls VCS, PRs, agents, remote and automations contracts; prioritize extracting consumer-owned seams, not fragmenting its storage. |
| thread-sidebar | 18 / 12 | [Manifest](../plugins/@dshfiles/thread-sidebar/package.json), [client imports](../plugins/@dshfiles/thread-sidebar/src/client.tsx#L1-L48). Imports jj API, jj-owned no-folder semantics and account API. General thread navigation should survive without these producers. |
| jj-integration | 12 / 6 | [Manifest/exports](../plugins/@dshfiles/jj-integration/package.json#L12-L72), [Host API](../plugins/@dshfiles/jj-integration/src/host.ts#L70-L80). Owns git and jj workspaces, scratch creation, automatic land, cleanup, checkout updating and composer admission. Strongest responsibility-concentration finding. |
| memory | 13 / 2 | [Manifest](../plugins/@dshfiles/memory/package.json). Fanout triage candidate, not a proven chat-blocking dependency. |
| shared-runtime / plugin-ui | 1 / 83; 0 / 71 | [Runtime manifest](../plugins/@dshfiles/shared-runtime/package.json), [UI manifest](../plugins/@dshfiles/plugin-ui/package.json). High fan-in alone is normal for libraries; not evidence of a god plugin. Keep domain policy out of shared utilities. |

Positive existing seams:

- [VcsProviders](../plugins/@dshfiles/vcs-provider-port/src/index.ts#L23-L104)
  declares a discoverable multi-provider Host API. Missing/failing detection is
  skipped. Its contract already covers provision/snapshot/restore. Its broad
  snapshot and placement responsibilities should be capability-separated only
  where consumers need that separation, not replaced wholesale.
- [Boundary rules](plugin-boundaries.md#L9-L23) already require consumer-owned
  contracts and prohibit optional-peer cycles. Preserve this direction.
- [Changes facet use](../plugins/@dshfiles/jj-integration/src/client.tsx#L127-L132)
  renders an optional producer without making that producer a hard screen owner.
- [Host prompt restoration](../plugins/@dshfiles/jj-integration/src/host-hooks-promise.ts#L11-L49)
  restores missing managed folders before the native cwd check, catches errors,
  and only emits warnings. Do not confuse it with first-send provisioning.

## Plan A — conversation admission independent of VCS (priority 1)

**Adopt/extend:** extend owned session-controller and rich-composer contracts plus
the existing vcs-provider-port. No core patch, second chat implementation,
feature flag or optional-peer workaround. This replaces the interception path
for everyone; optionality is about installed capabilities and user intent.

### Interface owners

| Interface | Owner | Adapters / callers |
| --- | --- | --- |
| Thread placement request/result and exactly-once request identity | session-controller, published dshx module | Browser rich-composer, backlog, project-automations and agent APIs consume it. |
| Draft transfer and submit lifecycle hook | rich-composer, published typed client contract | Thread placement contributes through the hook, never document-level click/keydown interception. |
| Scratch/non-repository folder creation and promotion semantics | workspace-folder-picker (project/folder lifecycle owner) | No-folder caller and sidebar consume it; jj no longer owns the path marker. Keep session creation in session-controller. |
| Repository detection, capabilities and workspace provisioning | vcs-provider-port | Initially current jj-integration provider; git and jj backends already satisfy internal backend interface. |
| Verified landing / destructive cleanup | Existing VCS implementation, separate from send | Project Checks emits verification, VCS verifies ownership; chat does not wait for landing or cleanup. |

Conceptual result (not a proposed drop-in schema):

```ts
// Owned by session-controller; errors never downgrade required isolation.
type Placement =
  | { kind: 'existing'; workspaceId: string }
  | { kind: 'scratch' }
  | { kind: 'isolated'; workspaceId: string; base?: string }
type PlacementResult =
  | { kind: 'ready'; workspaceId: string; ownership: 'shared' | 'exclusive' }
  | { kind: 'blocked'; reason: 'provider-unavailable' | 'ambiguous-base' | 'setup-failed'; recovery: string }
```

Do not guess intent from “hello” versus code prose. Existing/scratch conversations
can chat without VCS; explicit isolated requests fail closed. Recovery offers
**Retry**, **choose an exact base**, or an explicit **continue in existing/scratch
folder** action that updates placement intent before resubmission. Never silently
change cwd, pick a conflicted target, or grant file safety to a chat-only context.

### Phases and acceptance

1. **Contract and characterization:** record all browser/tool/backlog/automation
   entry points, their placement defaults and current settings semantics. Add
   Host placement contract and typed composer hook tests before moving behavior.
   Missing provider returns a typed result, not an API-not-found exception.
2. **Move orchestration:** route first-send through the shared placement owner;
   keep warmup as a cancelable optimization. Move no-folder lifecycle out of jj.
   Persist authoritative placement on Host, not client-only state. Remove the
   old capture listeners in the same replacement change; no dual delivery path.
3. **Unify callers:** browser, direct thread tools, backlog and automations all
   use the same placement request contract. Keep each product's explicit default
   documented; existing API requests must not gain isolation as a side effect.
4. **Focused release proof:** use disposable profiles only, never the live Host.
   Matrix below must pass before rollout; then rebuild only authorized artifacts.

| Fixture | Required result |
| --- | --- |
| No VCS plugin; existing valid cwd; send “hello” | Session and one prompt accepted; no jj process spawned. |
| Plain folder, jj absent; scratch/new conversation | Chat works; no synthetic jj repository, no bookmark lookup. |
| Git-only repository, jj absent; explicit isolation | Git adapter creates one owned worktree; one send. |
| Colocated jj+git, jj absent; explicit isolation | Typed unavailable result; no git fallback or source write. |
| `main` has two targets; existing-folder chat | No provisioning; one prompt accepted. |
| Same conflict; explicit isolation | No workspace created; draft intact; exact-base recovery; retry creates one workspace. |
| Missing provider + required isolation | Blocked with explicit alternatives, never downgraded to shared. |
| Double-click/Enter, cancellation, reload during warmup, two blank Sessions | At most one delivery per request; no lost attachments/references, no stolen navigation, spare cleanup remains owned. |
| Another Session owns managed cwd | Never silently share; preserve guard, require valid exclusive placement or explicit different folder. |
| Agent/backlog/automation entry points | Same intent semantics and failure types as browser; no bypass of placement guarantees. |

## Plan B — shrink cross-plugin owners without splitting everything (priority 2)

Can start contract discovery alongside Plan A; implementation follows A's stable
placement and scratch ownership. Keep each storage/transaction owner intact.

1. **Consumer-owned sidebar contributions:** thread-sidebar publishes typed
   status/action contributor seats. VCS contributes Land/status, ai-accounts
   contributes account state, remote integration contributes remote details.
   Sidebar owns ordering, empty rendering and cancellation. Remove direct
   producer API imports after contributors cover parity. Test local thread list,
   open, rename and archive with each producer absent and when one fails.
2. **Remove VCS-specific project knowledge:** workspace-folder-picker owns
   project identity/metadata seats. Move generic no-folder data and project
   ancestry queries there. Backlog consumes project identity and main-branch
   capabilities instead of jjIntegrationApi. Branch lookup failures must stay
   explicit for completion gates, not silently mark work landed on `main`.
3. **Adapter packaging only when independence is proven:** one provider package
   with two internal adapters is acceptable today. Separate jj and git provider
   packages only if users can install/build/activate each without the other's
   executable, lifecycle or runtime bundle. Extract common workspace ownership
   metadata once, with versioned migrations; never duplicate cleanup stores.
   vcs-provider-port stays implementation-free. Test provider tie/priority,
   colocated routing, unsupported paths and errors independently.
4. **Optional automation boundary:** automatic land, fetch, cleanup and checkout
   update must not run merely because chat needs scratch placement. Preserve
   existing controls and verification/ownership gates. Extract a substantial
   VCS/project-checks integration only if both sides operate alone and lifecycle
   tests demonstrate that boundary; no adapter plugin for every small call.
5. **Enforce a dependency budget:** review new domain-to-domain imports against
   the consumer-owned seat rule. Keep package-cycle checks, add absence/failure
   composition checks for the named screens. Do not use optional peers to hide
   cycles. A green manifest DAG is necessary, not sufficient.

### Coordination and non-goals

Open upstream PRs checked at audit start:
[#267](https://github.com/astahmer/dshfiles/pull/267) adds conflicted-bookmark recovery;
[#263](https://github.com/astahmer/dshfiles/pull/263) adds workspace/base selection.
Reuse their intended recovery/selection UX after reviewing their current patches;
this plan neither reimplements nor claims either is merged. Do not relax the
refusal to make that UX disappear. Active sibling workers cover duplicate remote
thread entries and thread-question handling; their files and fixes are excluded.

No feature flags, generic god registry, per-operation microplugins, core patches,
automatic bookmark repair, live deployment, or main-branch pushes are authorized
by this audit. Each phase should be a separate scoped PR with focused fixtures.

## Verification receipt and limitations

- Fresh upstream fetch: base above; managed isolated workspace was already on
  that exact upstream parent. Remote identities verified: upstream Astahmer,
  origin Neolectron; upstream default branch `main`.
- Read-only source evidence above, graph inventory and exhaustive cycle walk:
  125 plugin packages, 397 edges, zero cycles. Counts include all four manifest
  dependency classes; they do not certify runtime composition or all workspace
  packages outside `plugins/@dshfiles`.
- `node scripts/workspace-cycles.mjs` could not load `effect` in the fresh
  workspace (ERR_MODULE_NOT_FOUND). No install was performed for a docs audit;
  the standalone manifest graph check is not reported as SDK-check success.
- Existing integration tests cited above were inspected, not executed. No
  failing-runtime trace, missing-jj reproduction, scratch boot or UI evidence
  was collected. Those are implementation-phase acceptance criteria, not
  results of this documentation-only audit.
