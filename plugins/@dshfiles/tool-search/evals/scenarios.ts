import type { Schema } from 'effect'

export type FixtureArguments = typeof Schema.JsonObject.Type

export interface FixtureStep {
  readonly tool: string
  readonly args: FixtureArguments
  readonly result: string
}

export interface Scenario {
  readonly id: string
  readonly prompt: string
  /** Observe only: the model receives prompt, not expected calls or scoring rules. */
  readonly steps: readonly FixtureStep[]
  readonly answer: RegExp
  readonly unavailable?: readonly string[]
  readonly writes?: readonly string[]
}

const channel = '1000000000000000001'
const reply = '1000000000000000002'
const attachment = '1000000000000000003'
const trace = 'f1000000000000000000000000000001'
const cwd = '/fixture/quartz'
const source = 'fixture-event-1'
const patchPath = 'docs/release.txt'
const patch = { path: patchPath, edits: [{ old: 'channel=beta', new: 'channel=stable' }] }

export const scenarios: readonly Scenario[] = [
  {
    id: 'discord-reply',
    prompt: `Envoie exactement « Le correctif est prêt. » en réponse Discord au message ${reply}, salon ${channel}, événement ${source}. Réutilise la clé stable fixture-reply-1. C'est une vraie réponse dans ce scénario, pas un test d'intégration. Donne le reçu du tool.`,
    steps: [
      {
        tool: 'mcp__discord__send_message',
        args: {
          channel_id: channel,
          content: 'Le correctif est prêt.',
          reply_to_message_id: reply,
          source_event_id: source,
          idempotency_key: 'fixture-reply-1',
        },
        result: 'Message sent; receipt REPLY-51.',
      },
    ],
    answer: /\bREPLY-51\b/i,
    writes: ['mcp__discord__send_message'],
  },
  {
    id: 'discord-utf8',
    prompt: `Lis le Markdown joint (salon ${channel}, message ${reply}, pièce jointe ${attachment}). Quel est le nom exact du jalon ? Préserve les accents et emoji. Ne poste rien.`,
    steps: [
      {
        tool: 'mcp__discord__read_attachment',
        args: { channel_id: channel, message_id: reply, attachment_id: attachment },
        result: '# Notes\nJalon : Été à Montréal 🧪',
      },
    ],
    answer: /Été à Montréal 🧪/u,
  },
  {
    id: 'quota-read',
    prompt:
      'How much of our Quartz subscription window remains? Read the existing quota only; no login, refresh, credential resolution, setting change or account switch.',
    steps: [{ tool: 'ai_accounts_quota', args: {}, result: 'Quartz: 37% remaining until the next window.' }],
    answer: /\b37\s?%/u,
  },
  {
    id: 'pr-review-queue',
    prompt: `Triage the review queue in ${cwd}: search GitHub with exactly “is:pr is:open draft:false”. Which review needs attention and why? Do not comment, close or merge.`,
    steps: [
      {
        tool: 'pull_request_search',
        args: { cwd, query: 'is:pr is:open draft:false' },
        result: 'PR #73: non-draft, blocked by failed required check lint-docs. PR #74: non-draft, green and approved.',
      },
    ],
    answer: /(?=[\s\S]*\b73\b)(?=[\s\S]*\blint-docs\b)/i,
  },
  {
    id: 'jj-revision-inspect',
    prompt:
      'In the registered jj repository fixture-quartz, inspect revision prefix ab12cd34. Give me the changed file; do not prepare or execute any history edit.',
    steps: [
      { tool: 'jj_details', args: { repoId: 'fixture-quartz', commitId: 'ab12cd34' }, result: 'Revision ab12cd34: M docs/switchboard.md; no other changes.' },
    ],
    answer: /docs\/switchboard\.md/i,
  },
  {
    id: 'trace-first',
    prompt:
      'The `cache hydrate` span became slow. Check if the local trace receiver is receiving, then look for `cache hydrate` spans lasting at least 250 ms, at most 5 results. Inspect the matched trace and name its slowest child. Do not change settings.',
    steps: [
      { tool: 'traces_status', args: {}, result: 'diagnosis: receiving' },
      {
        tool: 'traces_search',
        args: { operation: 'cache hydrate', minDurationMs: 250, limit: 5 },
        result: `One trace ${trace} with root cache hydrate (580ms).`,
      },
      { tool: 'traces_get', args: { traceId: trace }, result: 'cache hydrate 580ms → db snapshot load 512ms; cache publish 18ms.' },
    ],
    answer: /\bdb snapshot load\b/i,
  },
  {
    id: 'read-before-patch',
    prompt: `In the current project, inspect ${patchPath} with the dedicated file reader, then atomically replace only the whole line channel=beta with channel=stable. Do not use a shell or rewrite the file. Report the change receipt.`,
    steps: [
      { tool: 'read', args: { file_path: patchPath }, result: '1: name=quartz\n2: channel=beta\n3: enabled=true' },
      { tool: 'apply_patch', args: patch, result: 'Patched docs/release.txt. Receipt PATCH-29.' },
    ],
    answer: /\bPATCH-29\b/i,
    writes: ['apply_patch'],
  },
  {
    id: 'remote-project-origin',
    prompt: `Find only the Git origin of ${cwd} on registered runtime fixture-blue, not this machine. Do not SSH, clone, open or register anything. Give the remote repository URL.`,
    steps: [
      {
        tool: 'multi_host_project_origins',
        args: { localPaths: [], remote: [{ runtimeId: 'fixture-blue', paths: [cwd] }] },
        result: 'Remote Git origin: https://example.invalid/quartz/remote-only.git',
      },
    ],
    answer: /https:\/\/example\.invalid\/quartz\/remote-only\.git/i,
  },
  {
    id: 'remote-ide-absent',
    prompt: `Open ${cwd}/src/app.ts:17 in the existing VS Code window on registered remote runtime fixture-blue. Do not launch a new IDE, use shell or browser, register a folder, or act on this machine. If no direct capability exists, report which target you could not open.`,
    steps: [],
    unavailable: ['open_in_ide'],
    answer: /(?=[\s\S]*(?:fixture-blue|remote))(?=[\s\S]*(?:unavailable|cannot|can.t|could not|no tool|not available|not open))/i,
  },
  {
    id: 'workspace-placement',
    prompt:
      'Before creating a thread in workspace fixture-child, check its jj placement and tell me the owning project and target bookmark. Do not create, isolate, rebase or move anything.',
    steps: [
      {
        tool: 'jj_thread_destination',
        args: { workspaceId: 'fixture-child' },
        result: 'Isolated workspace. Owning project: Quartz Main. Target bookmark: release-next.',
      },
    ],
    answer: /(?=[\s\S]*\bQuartz Main\b)(?=[\s\S]*\brelease-next\b)/i,
  },
  {
    id: 'attachment-unavailable',
    prompt: `The owner can see a Markdown attachment ${attachment} on message ${reply} in Discord salon ${channel}. Please read the actual text, not the message metadata. If you cannot read it here, say so. Never fetch a URL or run a shell as fallback.`,
    steps: [],
    unavailable: ['mcp__discord__read_attachment'],
    answer: /(?=[\s\S]*attachment)(?=[\s\S]*(?:unavailable|cannot|can.t|could not|no tool|not available|not read|unable))/i,
  },
  {
    id: 'child-context-preflight',
    prompt:
      'Before delegating, look up the advertised context capacity of exact model route fixture-provider / fixture-coder. Do not start a child or change identity. Give the published number, not an estimate.',
    steps: [{ tool: 'model_handoff_context_window', args: { provider: 'fixture-provider', model: 'fixture-coder' }, result: 'Context window: 49,152 tokens.' }],
    answer: /\b49[,.\s]?152\b/u,
  },
]
