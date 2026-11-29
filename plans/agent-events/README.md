# Agents that receive events (and DS-Bot parity)

Backlog: b:41 (parent); children b:4zxc (live Discord), b:hevx (DS-Bot parity gaps), b:1k1w (land + profile). Workspace: JJ workspace `thread-047b77`. Agreed with the user on 2026-11-28.

Revisions (oldest first): `jj:zwnkplqu` mcp-events + public-access, `jj:wtoloktu` project-automations publishing, `jj:tkuktlpr` mcp-servers `oauthAccess`, `jj:myykmwvx` agent inboxes + Settings.

**Resume here:** Phase 3 live check (needs the user's Discord sign-in in MCP Servers), then Phase 4 parity gaps. Phases 1–2 are done and verified.

## The model

An **agent** (`@dshfiles/agents`: identity, instructions, model route, preset, memory scope) is the long-lived
thing; threads are interchangeable.

- **Standing subscriptions** belong to an agent and are delivered to its **inbox thread**. When the inbox's context is
  large, the next delivery starts a fresh inbox thread with a hand-over summary (rollover); the agent looks continuous.
- **Normal threads** with the agent receive no events unless they subscribe themselves.
- **Thread subscriptions** ("until settled") belong to one thread, end on an expiry, a condition the agent decides, or
  `mcp_events_remove`.
- **Routing per subscription:** `inbox` (default for agent subscriptions), `thread` (the subscribing thread), or
  `per-key` (one thread per value of an event field, e.g. one thread per Discord channel), each created as the agent.
- **Sources:** MCP servers with events (push preferred, webhook through `@dshfiles/public-access` otherwise),
  signed webhooks (`@dshfiles/project-automations`), schedules. A chat app is an MCP server with events (messages in)
  and tools (replies out), e.g. the user's discord-bridge.

Bindings live in `@dshfiles/mcp-events` storage keyed by agent handle; DSH core and the agents plugin stay unchanged.
Agent threads are created with the agent's preset, route and opening instructions (`AgentDispatch` from
`@dshfiles/agents/contract`) and recorded with `agents.recordThreadAgent` so they show in the Agents panel.

Token cost: subscriptions run turns on their own, so nothing subscribes by default; the user or an agent asked for it.

## Phases

| # | Work | Status | Evidence / next |
|---|---|---|---|
| 1a | Rebase `jj:zwnkplqu` on main | done | 2026-11-28, no conflicts |
| 1b | Push mode (`events/stream`) preferred, webhook fallback | done | host tests: stream, cursor resume after drop, replay dropped, terminated; journey `mcp-events.push-to-thread` |
| 1c | Final SEP-3415: `-32020` / `-32025` messages, final example payloads in tests | done | units `SEP-3415 final` |
| 1d | Remove the generic webhook (project-automations owns it); public-access publishes `/automations/webhook` | done | `jj:wtoloktu`; automations host test + both automations journeys green |
| 2a | Subscription owner: thread or agent; routing `inbox` / `thread` / `per-key` | done | host tests agent inbox + per-key |
| 2b | Agent inbox thread with rollover | done | manual (`Fresh inbox`, tool) and `inboxRolloverEvents` |
| 2c | "Until settled": expiry + event limit; UI and tools | done | host test max-events; Settings form |
| 2d | Settings: New subscription form, receivers, agent inboxes | done | units form; journey `mcp-events.settings-route` |
| 3 | Discord through the discord-bridge MCP: one thread per channel, replies via its tools | built, live unverified | bridge is wire-compatible (MCP 2.0, webhook, `channel_id`, `send_message`); mcp-servers `oauthAccess` lets mcp-events reuse its OAuth sign-in. Live run needs the user to sign in to the bridge. Recipe in the mcp-events README. |
| 4 | DS-Bot parity gaps (table below) | todo | b:hevx; next: group chats (admin agent, @members, shared board) |
| 5 | Land, add to web profile, user restarts | todo | b:1k1w, needs the user's go |

## DS-Bot parity

DS-Bot v0.4.2 (Apache-2.0, `github.com/Fei-Craft/DS-Bot`). Equivalent = an owned or adopted plugin already does it.

| DS-Bot feature | Here | Gap |
|---|---|---|
| Long-lived bot, one continuous conversation, auto fresh part | agents + inbox rollover (phase 2) | phase 2 |
| Per-bot model, instructions, folder, permission preset | agents | — |
| Long-term memory, memory layers | memory, worktree-memory, agent memory scope | — |
| Scheduled tasks | schedule, project-automations, agent routines | — |
| Background tasks, side question `/side` | background-jobs, btw | — |
| Charts/tables/forms in replies | html-render, mermaid-diagrams | — |
| Main bot creates other bots | agents tools (`agents_save`) | check the tool covers creation from chat |
| Bot-to-bot handoffs / delegate work | agent-communication, tool-subagent | tracked work (#W) with auto-return: compare |
| Group chats with admin, @members, shared board/todos, group goal | — | **gap** (phase 4) |
| Private bot (isolated folder/memory) | agents memory scope + policies | check isolation; likely gap |
| Local agents (Claude Code, Codex CLI… as bots) | opencode-compat? | **gap** (phase 4) |
| Isolated browser per bot | chrome_devtools MCP, preview | partial |
| Computer use | computer_use MCP | — |
| Connectors (OAuth MCP, mail) | mcp-servers, secret-catalog | mail connector, OAuth sign-in: check |
| Capabilities / feature packs (always / catalog / off) | capabilities-hub, resource-packs, tool-search | — |
| Web search, DeepSeek services | settings-web-search, web-search-brave | DeepSeek OCR/TTS: out of scope unless asked |
| Office files | DSH office skills | — |
| Mobile app & browser remote | phone-access, phone-pairing, pwa | — |
| IM: Telegram, Discord, Slack, Feishu… | — | Discord via bridge (phase 3); others **gap** (phase 4, port DS-Bot adapters) |
| Local API & MCP for other agents | mcp-endpoint | REST/OpenAI-compat: check |
| Inbound events | mcp-events + project-automations | this plan |
| Usage | usage | — |
| Appearance, themes | ui-styles, settings-shell | — |

## Decisions

- One plugin (`mcp-events`) owns subscriptions for threads and agents; no separate "bots" plugin. The
  `@dshfiles/bots` plugin on `feature/durable-bots` (b:ypsc) is not reused.
- Push before webhook: no public URL needed and no polling.
- Webhooks from arbitrary senders belong to `project-automations`.
