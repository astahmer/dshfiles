# Agent Questions

This bundle provides the Host-owned parent/child question contract and its
`ask_parent_question`, `answer_parent_question`, and `list_thread_questions` tools.
It also exposes `answer_thread_question` for continued native questions in live
root Sessions. It persists each child question under a stable id, binds it to one
direct parent and child Session, and keeps the answer available for a later wait
after Host restart.

Native tool approvals are different: DSH pins an in-process child's approval
policy to `never` and rejects its request before any answerer can hold it. This
bundle cannot turn that denial into a pending approval or grant it from the parent.
The child reports the limitation and the parent handles the operation in its own
scope. A human-authorized escalation contract is tracked in [Host gap 105](../../../plans/dsh-host-gaps.md).

The contract exposes separate request and wait operations. The child tool
returns the question id when Host shutdown interrupts a wait and accepts that id
to reattach directly. Answers are scoped to the exact parent Session that owns
the request. A cancelled or expired request cannot be answered later.

Each new question names a valid recommended option and an expiry behavior:
`recommended` returns that option to the child when the deadline passes, while
`defer` writes a private Markdown record under the child's workspace
`questions/` directory. Options have an id and label, plus an optional bounded
description. The record includes the question, context, options,
recommendation, child Session id, timestamps, and an answer placeholder. It is
not an answer transport; editing it does not deliver a response to the child.
Deferred file paths are relative, persisted with the question, and reused on
reattachment. Existing version-1 rows remain readable and keep their prior
no-default expiry behavior.

Requests are idempotent per parent, child, and operation id. The Host stores
rows per record under path-safe digests, allows at most 50 pending questions
per parent and 1,000 retained rows, and caps each request at one hour. Terminal
rows are eligible for cleanup after seven days when a later request performs
admission. Host shutdown interrupts active waits without cancelling their
durable pending rows.

The child tool waits three minutes by default. A request may override this with
`timeoutMs` from 1,000 ms to 3,600,000 ms. On expiry, it either returns the
selected recommendation or writes and records the deferred file before the
child continues.

## Cross-thread question inbox

`list_thread_questions` lists pending timed native forms across all Sessions
for a root Agent, or filters to one exact `sessionId`. It also lists durable
pending questions from the caller's own direct children. Non-root Agents see only
their direct-child questions and cannot scan native Sessions; root Agents can
inspect native forms in child Sessions. The inventory uses SessionQuery
projections and the parent-question store, not transcripts. Live Sessions come
from the Session store, so the default live-only inventory never lists the
persisted corpus; only `includeStopped` reads it. It reports options and recommendation markers, open
versus continued state, blocking/timed mode, answerability, and a page of results
(`offset`/`limit`). Root inventory scans Session projections with bounded
concurrency before paginating. Reading every Session is the expensive part — a
cold projection re-reads that session's log — so a Session the corpus reports as
not live is reused from a 30-second facts cache (live Sessions are always
re-read, because only a live Session can open or answer a question), and the
result reports `nativeSessionsReused` beside `nativeSessionsScanned`. Pass
`sessionId` to read one Session exactly and skip the corpus scan.

Native coverage is the timed `ask_user_question` projection; legacy-schema
calls are not included. A timed deadline is derived from the recorded tool-call
time and timeout argument or request-schema default, so `remainingMs` is an
estimate rather than the exact Client-attached Host timer. Missing or
unrecognized timeout metadata is reported as unknown. Native forms on child
Sessions and stopped/persisted Sessions are inspection-only: DSH's native answer
service accepts only continued forms owned by a live root Agent.

A form still open on screen is answerable too. DSH holds an open call on the
`user-questions/request` waterfall until its card settles, and the Host joins
that waterfall as its outermost listener (`src/open-form-answers.ts`), so an
Agent batch or an Inbox choice can win that race while the card is still up. The
batch is checked before delivery against the questions the form asked — one
answer per question, the asked ids only, offered labels only, one label for a
single-select question, and an option or custom text for every question — the
same rules a person's card applies, so a refused batch leaves the form open and
returns the reason. When that answer wins, the foreground wait closes, the
thread continues with that answer, and the form the browser still shows is
retracted through the request's cancellation signal. A form asked before this
plugin started is not held and stays answerable only in its thread; `canAnswer`
and `answerability` say which case applies. `answer_thread_question` submits a
complete structured batch to a form on a live root Agent, whether it was
continued past its wait or is still open; accepted continued replies are queued
until that Agent admits them. The native projection does not expose this
in-memory queue before
admission, so a continued row may still appear while its answer is queued; the
native service rejects duplicate submissions. `answer_parent_question` remains
the answer path for direct-child plugin questions. Global native inspection and
answering are root-only.

The same Host bundle supports revisioned Markdown feedback. A child submits an
exact workspace-relative line excerpt; the Host records its whole-file SHA-256
revision and rejects unsafe paths, symlinks, or excerpts that no longer match.
The direct parent can resolve up to 20 items in one call. Each resolution has a
durable receipt, and the child can retrieve it later after a one-way wakeup or
Host restart, including after the child Agent stops. The native subagent message
path may cold-resume the persisted direct child to deliver a notice; the durable
receipt remains authoritative if that wake fails. If the document changes or
becomes unreadable before resolution or retrieval, the receipt is marked stale
and the feedback must be re-anchored before the child acts. Feedback is never
applied automatically. Cold-session revision checks read the persisted Session
header through `dsh-session-query`; feedback rows keep only the workspace-relative
path and hash. Element anchors still require a browser/evidence provider.

## Root questions use the native timed mode

The inbox reads DSH's own root questions and can answer continued calls; it does
not replace the native question service. The `web` profile switches DSH's own
`tool-ask-user` row to `mode: timed` with a 300 s foreground wait
(`profiles/web/cordis.patch.yml`). After that wait the tool returns
`{ pending: true, callId }` and the root Agent keeps working; the question stays
answerable, and a late answer is steered in as a `user-question-reply` message.
`timeout: -1` still blocks until answered. The browser journey
[agent-questions-timed.feature](../../../tooling/dshx/e2e/features/agent-questions-timed.feature)
boots the web seed's own timed row and proves the ticking countdown and
Recommended badge, the pending result while the Agent continues, a late Submit
arriving as a user message tagged `answer_to_pending_question` with the call id.
It also opens the Inbox, answers a continued single-select native question there,
and verifies that the item resolves and the Agent receives the reply. The journey
covers Stop withdrawing the form and the pending card shown again after a Host
restart. An answer submitted after that restart does not reach the Agent: the
root Session is stopped then ([Host gap 16](../../../plans/dsh-host-gaps.md)).

The Client half only restyles that native card (`src/client.ts`): a tabular,
fixed-width countdown so it stops jittering, a header that stacks below 480 px
of card width, and the question clamped to three lines that expands on hover or
keyboard focus in the header. The card's classes are CSS-module hashes, so the
rules key on `data-question-key`, element structure and class-name suffixes; a
DSH update that reshapes the card drops them silently. A real "Show more"
button needs DOM the card does not expose. The Client has its own
`tsconfig.client.json` because the Client `ISessions` face would win the
`Context.sessions` declaration merge over the Host store the tools use.

## Design decisions

- **Reuse `ask_user_question` for root async, never a second root tool.** Two
  rows with the same tool name throw on insertion, and the Host projection
  (`isTimedAskUserQuestionSchema`) and the Web tool view both hard-code the
  name, so a renamed wrapper would lose the card, countdown and late reply.
- **Subagents get their own tool, routed to the direct parent.** A child cannot
  open the human card (`UserQuestionService.assertLiveRoot` throws
  `DELEGATED_CALLER`), and the card belongs to the root composer. The parent
  answers itself or escalates by asking the human with the ordinary
  `ask_user_question`.
- **The durable row is the answer transport; the inbox is only a wakeup.**
  `ctx.subagents.sendMessage` is one-way and returns a `MessageId`, not a reply
  handle. A prose message to the parent never settles a question.
- **Not built on `@dshfiles/agent-communication`.** That plugin serves
  independent peers through durable topics; a parent/child question is a direct
  runtime relationship with its own ownership checks.
- **Every child question declares a recommendation.** Without one, expiry
  could only block (defeating async) or defer every timeout to a file.
- **Deferred questions are flat, workspace-relative files.** `ls questions/` is
  the index, the files are reviewable and committable, and a later Session can
  pick up open decisions by reading the folder. Nothing prunes the folder; the
  repository owns it.

## Verify

Run `pnpm typecheck`, `pnpm test`, and `pnpm build` from this package. `pnpm verify:scratch` composes the package with its synthetic-provider cold-resume fixture in an isolated scratch DSH profile; it does not change the active profile.

On 2026-11-11, live real-provider children called `ask_parent_question` and were answered with `answer_parent_question` through the active Host: a `codex-alex2/gpt-6.1-terra` child received `cobalt`, and an `opencode-go-alex/deepseek-v4.1-flash` child received `cobalt` and continued. Both questions resolved by answer, not by expiry. This verifies the live exchange, not cold resume across a Host restart.
