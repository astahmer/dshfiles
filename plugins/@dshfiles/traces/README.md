# @dshfiles/traces

![Trace list and span waterfall](docs/screenshots/trace-explorer.png)

![Log search with trace correlation](docs/screenshots/log-explorer.png)

![Service dependency map](docs/screenshots/service-map.png)

![Metric list with one chart per metric](docs/screenshots/metric-charts.png)

![Per-thread Traces facet in the thread panel, opened from the thread header](docs/screenshots/thread-traces-tab.png)

![Alert rules over stored telemetry](docs/screenshots/alert-rules.png)

![Boards and saved views](docs/screenshots/boards-and-saved-views.png)

![A browser thread switch with its dshx calls and the Host spans they caused in one trace](docs/screenshots/browser-interaction-traces.png)

![Span ↔ transcript links](docs/screenshots/trace-transcript-links.png)

![List-price cost on traces](docs/screenshots/span-cost.png)

A local OpenTelemetry viewer inside DSH, in the spirit of [Maple Local](https://maple.dev/): one OTLP/HTTP receiver on
`127.0.0.1:4318`, an embedded SQLite store, a typed query API with agent tools, and a **Traces: Explorer** reusable view with a trace
list, a span waterfall, a per-span attribute panel, log search correlated with traces and spans, a service map, metric
charts, a service/operation overview and error groups.

It is a generic viewer: anything that speaks OTLP/HTTP can send to it, with any `service.name`, resource, scope,
span kind or attribute key. Select a row and choose **Zoom to selected span** to fit its recorded interval. The axis
starts at the displayed trace offset; overlapping bars are clipped, while all rows, details and full-trace totals stay
available. **Show full trace** restores the original scale. The view refreshes from stored OTLP batches, not from live
span-start events: a recorded trace can still receive more spans.

![Zoomed waterfall with synthetic spans at phone width](docs/screenshots/trace-explorer-zoom.png)

DSH-specific touches are enrichments only: a span carrying `dsh.session.id` gets an
**Open thread** button that lands Chat on its turn, step or tool call, each turn's footer gets a **Trace** button,
and `dshx.cost.usd` shows as list-price cost ([below](#trace--transcript-links)).

Choice: **build with dshx**. The marketplace has exporters (LoongSuite, dsh-observe) but no in-DSH viewer, and an
external viewer (otel-desktop-viewer, Jaeger) cannot open a DSH thread or serve agent tools.

## Sending telemetry here

Point an exporter at the receiver with the standard variable:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
```

DSH itself needs no variable: in `plugin` and `both` modes the receiver publishes its bound address to its own Host
process through `@dshfiles/dshx/tracing` (`publishLocalOtlpEndpoint`), and agent telemetry (turn, step, model and tool spans), dshx
tracing (plugin API, jj, secret, Jev spans) and the usage plugin's metrics push deliver there, re-reading the target at every export. The address is
withdrawn when the receiver stops, loses its port or switches to `external`. An explicit `OTEL_EXPORTER_OTLP_ENDPOINT`
in the Host environment always wins; see [observability](../../../docs/observability.md#in-dsh-viewer-dshfilestraces).

When nothing arrives, the panel and `traces_status` carry a `diagnosis` (`waiting`, `receiving`, `exporting-elsewhere`,
`no-exporter`, `port-in-use`, `external-mode`, `failed`) and `exporters` (where this process's spans and metrics go
now). A restart from the DSH UI reuses the supervisor's environment, so a launcher environment change needs `dsh-web`
restarted from a terminal.

Browser interactions (`thread switch`, `new thread`, `panel open`, `composer send`) arrive as service `dshfiles-web`
through the Host, not from the page: dshx forwards them to this receiver like its own spans, with the dshx calls each
interaction made as client spans and the Host spans those calls caused nested under them (catalog feature
`browser-interaction-traces`; [observability](../../../docs/observability.md#browser-interactions-dshfiles-web)).

## Per-thread Traces facet

Every thread gets a **Traces** facet in its thread panel (productivity pass Q5: the thread header has no view tabs; the
stage is always Chat). Open it from the header's **More thread actions › Open in › Traces**, a turn's **Trace** button or any
pane's **Choose a view**, as a movable pane. It is still registered as a `conversation.view` entry
(`order: 11`, after Trajectory at 10, which only shows with developer tools on); Rich Composer turns every non-Chat view
into a facet (`@dshfiles/rich-composer/thread-views`). It shows that thread's telemetry only:
every trace in which any span carries `dsh.session.id` = the thread's Session id, so plugin spans nested under an agent
turn count even without the attribute. A **Requests** facet follows at `order: 12`; it reuses the Usage request log and
filters it by the current Session id, with the same status, search and sorting controls.

- **Summary**: traces, spans, error spans, total trace time, model calls (`gen_ai.operation.name = chat`, one per
  attempt), tool calls (`execute_tool`), trace and model-call p50 · p95, and `gen_ai.usage.*` token totals summed over
  model calls only (the turn span repeats them as its own totals), and the list-price **Cost** when spans are priced.
  Unclassified producers fall back to the span-name prefix (`chat `, `execute_tool `, `invoke_agent`).
- **Turns**: the thread's traces newest first, each with its cost; a row opens the panel's span waterfall and span
  detail, where **Show in chat** replaces Open thread for this thread's spans.
- **Logs**: records correlated with one of the thread's traces, or carrying its `dsh.session.id`; a span's
  **Logs for this span** narrows them.
- **Empty**: says that nothing carried this thread's id yet, plus the receiver diagnosis (exporter elsewhere or off,
  port held, external mode) with the restart hint.

Agent-tool calls into dshx APIs carry the calling Session as `dsh.session.id` on their dispatch span, so the plugin
work a thread's agent triggers shows up even without an agent telemetry exporter. Turn, step, model and tool spans come
from [`@dshfiles/agent-telemetry`](../agent-telemetry/README.md) (or any exporter keeping LoongSuite's attribute names). The tab reads
`traces_session_summary`, `traces_search` with `sessionId` and `traces_search_logs` with `sessionId`, so an agent sees
the same data.

## Alerts

Rules run on the Host every minute (and on **Evaluate now**) over the stored spans, in the spirit of Maple's alerts:

| Kind         | Value                                          | Threshold                 |
| ------------ | ---------------------------------------------- | ------------------------- |
| `error-rate` | failed share of the matching spans             | 0 to 1 (0.2 = 20%)        |
| `latency`    | p50/p90/p95/p99 duration of the matching spans | ms                        |
| `throughput` | matching spans per minute                      | spans/min, above or below |
| `span-count` | matching spans in the window                   | spans, above or below     |
| `duration`   | any matching span longer than the threshold    | ms (a 15-minute turn, …)  |

Each rule has a filter (service, span name exact or a `prefix*`, one attribute `key=value` or `key=*`), a window (a
span counts in the window it **ended** in), a comparator, a minimum span count (error-rate and latency stay quiet below
it), a severity, and three switches: enabled, announce, mark threads.

- **States.** `ok` or `firing`. A rule fires on the first breaching evaluation and resolves after **two** clear
  evaluations in a row, so a signal that swings every minute fires once. Disabling or deleting a firing rule resolves
  it. History keeps the newest 500 firing/resolved events with their value, sample count, sample trace and threads.
- **Delivery.** A firing rule shows in the **Alerts** tab with its value and sample trace, puts a red count on the tab
  and a banner above the other tabs, and is announced in-app wherever the user is (a `shell.overlay` client polls
  `traces-alerts/feed` every 15 s and renders the Host `Toast`; with permission from the Alerts tab, also a browser
  notification). The announced event id is shared across tabs in localStorage, so one alert is announced once, and a
  reload after a long absence announces nothing older than 10 minutes. With **mark threads**, the threads its spans
  carry (`dsh.session.id`, at most five) are marked unread through thread-sidebar's `thread-sidebar-attention`
  contract; without thread-sidebar the event records why nothing was marked. A muted rule (1 h, 4 h, 24 h) still
  evaluates and records events but announces and marks nothing.
- **Built-in rules**, seeded once when `alerts.db` is created (edits and deletions stick), enabled only where the rule
  names a failure: model call error rate (`chat *`) over 20% in 10 min with at least 5 calls, marking threads; and jj p95
  (`jj *`) over 5 s in 15 min with at least 5 runs. Two ship off because they would report expected work: an agent turn
  (`invoke_agent*`) over 15 min (a turn span is exported when the turn ends, so a long turn that finished successfully is
  work already done, not a failure) and plugin API error rate (`rpc.system=dshx`) over 20% with at least 20 calls. Enable
  either in the Alerts tab; a file that still carries the unedited long-turn rule has it turned off once by migration.
- **Storage.** `$DSH_HOME/plugins/traces/alerts.db`, apart from the span store so alert changes never migrate it. At
  most 50 rules; an evaluation samples the newest 20,000 matching spans per rule.
- **Its own telemetry.** Each evaluation is a `traces alerts evaluate` span with `dshx.traces.rules`, `.transitions`
  and `.firing`; this receiver drops the routine ones (no transition, no failure) and the `traces-alerts` /
  `traces-boards` dispatch spans, so the timer and the notifier poll never bury real traces. External viewers see all.
- **Gaps** ([ledger](../../../plans/dsh-host-gaps.md) 82–84): no Host-side announcement service (nothing is announced
  while no DSH page is open), no activity-timeline ingest, and thread attention without a reason.

## Boards and saved views

The **Boards** tab is a small fixed set of breakdowns over the window's spans, each row with count, error rate and
p50/p95/p99, and a row opens the trace list filtered to its spans:

| Board                     | Spans                          | One row per            |
| ------------------------- | ------------------------------ | ---------------------- |
| Slow tools                | `execute_tool *`               | `gen_ai.tool.name`     |
| Failing plugins           | `rpc.system=dshx` API dispatch | `dshx.plugin.package`  |
| Model latency by provider | `chat *`, with TTFT p50 · p95  | `gen_ai.provider.name` |
| Jobs                      | `job *`                        | `dsh.job.kind`         |
| jj commands               | `jj *`                         | span name              |

The header's **Views** menu opens any board and saves the panel's current view (tab, trace filters, log filters,
window, open board) under a name, then reapplies it. Saved views are browser presentation state (localStorage), not a
dashboard builder; `traces_breakdown` gives an agent the same groupings.

## Trace ↔ transcript links

Replaces session replay: the transcript is the replay, and each side links to the other.

- **Span → Chat.** The span panel's **Open thread** (Traces panel) or **Show in chat** (the thread's own Traces tab)
  opens the thread's Chat scrolled to and outlining what the span belongs to: the nearest span at or above it carrying
  `dsh.turn` names the turn, its `dsh.step` the step and, on a tool span, `gen_ai.tool.call.id` the tool call. A plugin
  span nested under a tool call therefore lands on that tool call; a subagent's span opens the subagent's thread.
- **Turn → trace.** Every completed Turn's action row (`conversation.chat.assistant-actions`) gets a **Trace** button that opens the thread's
  Traces tab on that turn's trace (`traces_search` with `sessionId` and `turn`). A turn exported a moment after it
  ended is retried for 20 s before the tab says no trace was recorded for it.

Both directions use DSH's own Conversation View focus request — every `conversation.view` entry is handed
`openView(view, focus)` and the `viewRequest` addressed to it — plus the owned Chat fork's
[`@dshfiles/chat/chat-focus`](../chat/README.md#focus-a-turn-step-tool-call-or-message-from-another-plugin) contract: the
focus encoding, the pending request a panel leaves before it opens a thread, and the View opener Chat hands its Turn
action rows. With the stock Chat row the Trace button does not render and Open thread opens the thread unfocused.

## List-price cost

[`@dshfiles/agent-telemetry`](../agent-telemetry/README.md#list-price-cost-on-model-spans) stamps `dshx.cost.usd` on
each priced model-call span (models.dev prices AI Accounts keeps, the usage ledger's source) and the turn's sum on
`invoke_agent`. This plugin only sums the model-call spans, never the turn span that repeats them: the thread
summary's **Cost** and per-turn cost in the Turns list, a span's own cost in the span panel, and **Model calls and
cost** per service and model (calls, tokens, cost) above the Operations table. `traces_session_summary` returns
`costUsd` and `turnCosts`, `traces_search` each trace's `costUsd`, and `traces_list_services` the `models` table. A span
without the attribute (older spans, other senders) shows no cost rather than $0.

## Settings (`dshfiles-traces`)

| Setting                 | Default     | Effect                                                                                                                                                     |
| ----------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`                  | `plugin`    | `plugin`: the receiver owns the port. `external`: receiver off, another viewer owns it. `both`: store here and forward to `forwardUrl`.                    |
| `host`                  | `127.0.0.1` | Listen address.                                                                                                                                            |
| `allowNonLoopback`      | `false`     | A non-loopback `host` is refused unless this is on.                                                                                                        |
| `port`                  | `4318`      | OTLP/HTTP port; `0` picks a free one (the panel shows it).                                                                                                 |
| `forwardUrl`            | empty       | `both` mode: the external viewer's OTLP base URL, e.g. `http://127.0.0.1:4319`. The raw body is forwarded to `/v1/<signal>`.                               |
| `externalViewerUrl`     | empty       | Linked from the panel in `external` and `both` modes, e.g. `http://127.0.0.1:8000` for otel-desktop-viewer.                                                |
| `redactGenAiContent`    | `true`      | Store GenAI message, prompt and tool-payload attributes as `[redacted: N chars]`. The span panel says when a value was redacted.                           |
| `retentionHours`        | `72`        | Drop telemetry received longer ago.                                                                                                                        |
| `retentionSpans`        | `100000`    | Keep at most this many spans; whole traces drop, oldest first.                                                                                             |
| `retentionLogs`         | `100000`    | Keep at most this many log records, oldest first.                                                                                                          |
| `retentionMetricPoints` | `200000`    | Keep at most this many metric data points, oldest first.                                                                                                   |
| `eventLoopStallMs`      | `100`       | Record a `host event-loop stall` span when the Host loop was blocked at least this long; `0` stops the probe. See [Event-loop stalls](#event-loop-stalls). |

Settings apply live: changing `mode`, `host` or `port` restarts the receiver without a Host restart.

How the modes map to `OTEL_EXPORTER_OTLP_ENDPOINT`:

- `plugin` / `both`: the endpoint is this receiver, `http://<host>:<port>`.
- `external`: the endpoint is the external viewer; this panel only shows what it stored before.
- `both` with an external viewer: run the viewer on another port (for example 4319) and set `forwardUrl` to it.

## Agent tools

Every read the panel makes is a read-only tool; the destructive verbs (`traces_clear`, `traces_alert_delete`) need an
explicit opt-in, and so does `traces_reclaim_space`, which can block the Host for seconds.

| Tool                     | What it returns                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `traces_search`          | Traces newest first with their cost; filter by service, operation, error status, min duration, time, text, DSH session, turn.                 |
| `traces_get`             | One trace as a depth-first span tree with offsets, attributes, events and resource attributes.                                                |
| `traces_list_services`   | Per service and operation: count, error rate, p50/p95/p99 and max duration over a window; model calls, tokens and cost per service and model. |
| `traces_search_logs`     | Log records newest first; filter by service, min severity, text, one attribute, trace or span id, DSH session, time.                          |
| `traces_list_metrics`    | Metrics per service and name: type, unit, points, series, last value.                                                                         |
| `traces_get_metric`      | One metric's series per attribute set over a window (value, counter increase, or distribution mean).                                          |
| `traces_service_map`     | Services with span count, error rate and latency; cross-service parent → child calls with counts.                                             |
| `traces_error_groups`    | Error spans grouped by service, operation, error type and message shape, with a sample trace.                                                 |
| `traces_session_summary` | One thread's spans, errors, turns, model and tool calls, durations, model latency, token totals, cost in total and per turn.                  |
| `traces_status`          | Receiver mode, address, state, counters, forwarding, store size, exporter targets and a diagnosis.                                            |
| `traces_attention`       | Recent retained error spans, receiver and span timestamps, and whether the span store could be read.                                          |
| `traces_clear`           | Deletes every stored trace, log record and metric point; requires `confirm: true`.                                                            |
| `traces_alerts`          | Alert rules with filter, threshold, state and last value; firing count; the newest firing/resolved events.                                    |
| `traces_alert_save`      | Creates or replaces a rule (also enables or disables it); only when the user asked.                                                           |
| `traces_alert_mute`      | Mutes a rule for some minutes, or unmutes it; only when the user asked.                                                                       |
| `traces_alert_delete`    | Removes a rule (a firing one resolves); requires `confirm: true`.                                                                             |
| `traces_alerts_evaluate` | Evaluates every enabled rule now; only when the user asked.                                                                                   |
| `traces_breakdown`       | Groups a window's spans by service, span name or an attribute with count, error rate, percentiles and one measure.                            |
| `traces_stalls`          | Host event-loop stalls newest first, each with the spans open while it lasted, the work it fills most first.                                  |
| `traces_store_space`     | The span store's pages, free pages, `auto_vacuum` mode and how a reclaim would run.                                                           |
| `traces_reclaim_space`   | Gives the store's free pages back and reports the bytes freed; requires `confirm: true`. See [Store space](#store-space).                     |

`traces_attention` is an on-demand check, not a health verdict. It looks at error spans that **started** in the last hour,
counts up to 100 (marked as a lower bound if there are more), and returns one sample `traceId` for `traces_get`. It reads
no span names, messages, payloads or attributes. `none-observed` means there were retained spans in the window but none
with error status. `no-spans-in-window` and a failed store read leave the failure count unknown. Retention, missing
exporters and sampling can all hide failures. `available` means only that this read worked; if the plugin could not
activate, the tool itself is absent and the DSH Host startup logs are the place to look.

The timestamp of the latest retained span start is independent of the last processed OTLP request. The latter can be
from before a receiver rebind, from another OTLP signal, or from a request that accepted no items. Use `traces_status`
for receiver and exporter diagnosis. The read is timed by `traces/attention` dispatch and `execute_tool traces_attention`
when called by an agent; as with the other traces reads, the local receiver discards its own dispatch span.

## Event-loop stalls

The Host half runs a timer-drift probe: a 100 ms `setInterval` (unref'd) that measures how late each tick arrives. A
tick at least `eventLoopStallMs` late (default 100 ms) means the loop was blocked that long, ending now; it becomes a
root span `host event-loop stall` timed from the probe's clock, with `host.event_loop.stall_ms`,
`host.event_loop.threshold_ms`, `host.event_loop.probe_interval_ms` and, after a burst, `host.event_loop.stalls_dropped`.
At most 30 are recorded a minute.

- **Cost.** Measured on an idle Node 22.23 process over 8 s: no probe 0.09 ms CPU per second, this 100 ms probe
  0.69 ms/s (+0.6), a 50 ms probe 1.27 ms/s, a 20 ms probe 2.40 ms/s, `monitorEventLoopDelay({ resolution: 20 })` with
  a 1 s poll 1.16 ms/s. Only the 100 ms timer stays under 1 ms/s, so it is a timer, not the histogram.
- **What it catches.** Every stall of `threshold + 100` ms or more; a shorter one only when it starts late in a tick.
  The span's length is a lower bound.
- **Attribution.** Spans arrive when they end, so the probe cannot see what was open. `traces_stalls` asks the store
  instead: for each stall, the spans that overlapped it (started at most 10 minutes before), ranked by
  overlap² / duration, so the span the stall fills (a `sqlite lock wait`, `usage index`, a tool call) ranks above the
  turn that merely contains it. Stalls also show in `traces_search` with `operation: 'host event-loop stall'`.
- **SQLite lock waits** come from `@dshfiles/sqlite-store`: a `sqlite lock wait` span for a transaction that waited at
  least 50 ms to start, with `db.namespace` (the file name) and `db.sqlite.lock_wait_ms`.

## Store space

New span stores are created with `auto_vacuum = INCREMENTAL` and `@dshfiles/sqlite-store` returns up to 32 free pages
every 5 minutes. A store created before that keeps `auto_vacuum = NONE`: retention deletes leave free pages that later
inserts reuse but the file never shrinks. Measured on a copy of a live store (2026-11-11): 15,786 pages of 4 KiB,
3,585 free (14.7 MB of 64.7 MB).

`traces_store_space` reports the mode and free pages. `traces_reclaim_space { confirm: true }`, run only on a user's
request, gives them back: on an incremental store an `incremental_vacuum` (2.4 s for 27 MB free on that copy), on an
older one a single `auto_vacuum = INCREMENTAL; VACUUM` that converts it (3.4 s on that copy, 64.7 → 41.5 MB, 23.2 MB
freed). The Host is blocked for that time, so it never runs on its own. The alerts store (116 KB) is not included.

## Decisions

- **Port strategy.** Default to the standard 4318 so a stock `OTEL_EXPORTER_OTLP_ENDPOINT` works. When another process
  holds it (otel-desktop-viewer, a collector), the receiver reports `port in use` in the panel and the status tool,
  keeps serving what is stored, and retries every 30 s, so stopping the other viewer hands the port over without a
  restart. `mode: external` turns the receiver off on purpose.
- **Protobuf.** LoongSuite uses `@opentelemetry/exporter-trace-otlp-proto`, which always sends protobuf and ignores
  `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL`, so protobuf has to be decoded. `@opentelemetry/otlp-transformer` 0.222 only
  serializes requests (it dropped protobufjs), so `src/otlp/protobuf.ts` is a small decoder for
  `ExportTraceServiceRequest` (opentelemetry-proto v1 field numbers) that emits the OTLP JSON mapping; both wire
  formats then cross one zod schema and one normalizer. Tests encode with the official SDK serializers
  (`ProtobufTraceSerializer`, `JsonTraceSerializer`, devDependencies only) and require identical spans from both.
- **Bounds.** Request bodies over 8 MiB get 413, gzip/deflate bodies may inflate to 32 MiB; span names keep 256
  characters, 128 attributes of 2,048 characters, 64 list items and 32 events.
- **Storage.** SQLite (`node:sqlite`, like usage and memory) at `$DSH_HOME/plugins/traces/traces.db`: spans, one row
  per trace (root, duration, counts, services, session) and deduplicated resource attributes. Retention drops whole
  traces so a kept trace never loses part of its tree. A thread's traces are those with any span of its Session
  (indexed `spans (session_id, trace_id)`), not the trace row's single session: a subagent's turns share their parent's
  trace, and picking one session per trace used to hide that trace from one of the two threads.
- **Cost at span end, not at query time.** Agent telemetry prices each call when it ends and this viewer sums one
  attribute, so the cost also reaches any external OTLP backend and keeps the price in force when the call ran; the
  viewer needs no pricing catalog. Spans recorded before that change show no cost.
- **Self-spans.** dshx records a span for every API dispatch; the traces API's own (`dshx.api.id = traces`) are
  dropped at ingest so the panel's 5-second polling never shows up as traces of itself.
- **Logs.** `POST /v1/logs` (JSON or protobuf, same decoder and bounds) stores records with severity, body (8 KiB),
  attributes, resource and their trace/span ids. The Logs tab filters by text, service, minimum severity and one
  `key=value` attribute; a record opens its trace, and a trace or a span opens only its own logs. With
  `redactGenAiContent`, a GenAI content event (`gen_ai.*` event name) keeps only its body size.
- **Service map.** An edge is a span whose parent belongs to another service (no `peer.service` guessing), so it
  only shows calls both sides exported. The SVG lays services out in columns by their longest incoming call chain;
  no graph library is involved.
- **Metrics.** `POST /v1/metrics` (JSON or protobuf) stores gauges, sums, histograms, exponential histograms and
  summaries as one row per data point (value, or count and sum for distributions), without buckets. The Metrics tab
  charts one metric at a time per attribute set (20 series, 500 points): a cumulative monotonic sum as its increase
  between exports (a reset restarts from the new value), a distribution as its mean. The service/operation overview
  still comes from spans. The usage plugin's ledger push lands here.

## Follow-ups

- Histogram bucket heatmaps and p95 from buckets; multiple metrics on one chart.
- Alerts: an announcement while no DSH page is open needs a Host notification service (gap 82).
- Out of scope: a dashboard builder and a query builder. Session replay is covered by the trace ↔ transcript links.
