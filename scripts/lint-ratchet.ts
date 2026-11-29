import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import * as Schema from 'effect/Schema'
import { ScriptJson } from './json.ts'

const lintRoots = ['tooling/dshx/packages', 'plugins', 'scripts']

// Files whose forwarding is the point: each is the target of its package's export map (the public
// surface of that package), a deliberate vendor shim, or the single JSON decode boundary that turns
// text into a value. Everything else imports the defining module directly.
const astGrepBoundaries = [
  'plugins/@dshfiles/storage-json/src/host.ts',
  'plugins/@dshfiles/session-persistence-jsonl/src/host.ts',
  'plugins/@dshfiles/storage-domain/src/native/index.ts',
  'plugins/@dshfiles/storage-domain/src/host.ts',
  'plugins/@dshfiles/session-log-window/src/index.ts',
  'scripts/json.ts',
  'tooling/dshx/packages/dshx/src/json.ts',
  'tooling/dshx/packages/setup-ui/src/api.ts',
  'plugins/@dshfiles/agents/src/contract.ts',
  'plugins/@dshfiles/credential-port/src/index.ts',
  'plugins/@dshfiles/multi-host/src/destination/index.ts',
  'plugins/@dshfiles/optmem-core/src/index.ts',
  'plugins/@dshfiles/plugin-ui/src/machine.ts',
  'plugins/@dshfiles/plugin-ui/src/shiki-slim.ts',
  'plugins/@dshfiles/plugin-ui/src/virtual.ts',
  'plugins/@dshfiles/plugin-ui/src/icons.ts',
  'plugins/@dshfiles/workspace-folder-picker/src/picker/index.ts',
  'plugins/@dshfiles/project-checks/src/api.ts',
  'tooling/dshx/packages/dshx/src/effect/index.ts',
  'plugins/@dshfiles/credential-port/src/effect.ts',
  'plugins/@dshfiles/jj-cli/src/index.ts',
  'plugins/@dshfiles/git-cli/src/index.ts',
  'plugins/@dshfiles/session-source-port/src/index.ts',
  'tooling/dshx/packages/dshx/src/effect/api.ts',
  'tooling/dshx/packages/dshx/src/effect/plugin.ts',
  'tooling/dshx/packages/dshx/src/effect/services.ts',
  'tooling/dshx/packages/dshx/src/effect/child-process-spawner.ts',
  'tooling/dshx/packages/dshx/src/effect/keyed-mutex.ts',
  'tooling/dshx/packages/dshx/src/effect/host-commands.ts',
  'tooling/dshx/packages/dshx/src/effect/host-prompt.ts',
  'tooling/dshx/packages/dshx/src/effect/settings.ts',
  'plugins/@dshfiles/usage/src/api.ts',
  // The `.` export of @dshfiles/sqlite-store: forwards the space types its consumers (traces) name.
  'plugins/@dshfiles/sqlite-store/src/sqlite-store.ts',
  // The `turn-admission-api` dshx module of session-controller: forwards the policy and snapshot contract chat reads.
  'plugins/@dshfiles/session-controller/src/turn-admission-api.ts',
  // The `revision-graph` dshx module of jj-integration: the layout and row cell jujutsu and diffs-review draw with.
  'plugins/@dshfiles/jj-integration/src/revision-graph.ts',
  // The `thread-directories` dshx module of thread-sidebar: the thread-folder API and hook other plugins group by.
  'plugins/@dshfiles/thread-sidebar/src/thread-directories.ts',
  // The `destinations` and `api` dshx modules also publish the section registry and update views they compose.
  'plugins/@dshfiles/thread-sidebar/src/destinations.ts',
  'plugins/@dshfiles/jj-integration/src/api.ts',
  'plugins/@dshfiles/input-trigger/src/client/index.ts',
  'plugins/@dshfiles/main-tabs/src/workbench-tabs.ts',
  'plugins/@dshfiles/rich-composer/src/conversation-contract.ts',
  // The `plugin-counts` dshx module of settings-shell: the count rule and the bundles API it counts.
  'plugins/@dshfiles/settings-shell/src/plugin-counts.ts',
  // The `rich-text-editor` dshx module and `./rich-text-editor` export of rich-composer: the editor other plugins embed.
  'plugins/@dshfiles/rich-composer/src/editor/index.ts',
  'tooling/dshx/packages/create-dshx/src/capabilities.ts',
  'tooling/dshx/packages/create-dshx/src/index.ts',
  'tooling/dshx/packages/dshx/client/index.d.ts',
  'tooling/dshx/packages/dshx/src/api/index.ts',
  'tooling/dshx/packages/dshx/src/client/index.ts',
  'tooling/dshx/packages/dshx/src/communication/index.ts',
  'tooling/dshx/packages/dshx/src/config/index.ts',
  'tooling/dshx/packages/dshx/src/conversation/index.ts',
  'tooling/dshx/packages/dshx/src/host/index.ts',
  'tooling/dshx/packages/dshx/src/index.ts',
  'tooling/dshx/packages/dshx/src/platform/index.ts',
  'tooling/dshx/packages/dshx/src/platform/host-api.ts',
  'tooling/dshx/packages/dshx/src/settings/index.ts',
  'tooling/dshx/packages/dshx/src/tooling/index.ts',
  'tooling/dshx/packages/dshx/src/tracing/index.ts',
]

// Vendored upstream source: kept byte-comparable to its pinned revision, so this repository's rules do not apply.
const astGrepVendored = [
  'plugins/@dshfiles/storage-domain/src/native/**',
  'plugins/@dshfiles/storage-json/src/native/**',
  'plugins/@dshfiles/session-persistence-jsonl/src/native/**',
  'plugins/@dshfiles/tool-fs/src/native/**',
  'plugins/@dshfiles/tool-bash/src/native/**',
  'plugins/@dshfiles/storage-domain/tests/**',
  'plugins/@dshfiles/storage-json/tests/**',
  'plugins/@dshfiles/model-selection/src/native/**',
  'plugins/@dshfiles/agent-preset/src/native/**',
  'plugins/@dshfiles/rich-composer/src/native/**',
  'plugins/@dshfiles/chat/src/native/**',
  // Chat's settings module keeps the native package's import surface for the forked views; oxlint ignores it too.
  'plugins/@dshfiles/chat/src/chat-settings.ts',
  'plugins/@dshfiles/session-controller/src/native/**',
  'plugins/@dshfiles/subprocess-local/src/native/**',
  'plugins/@dshfiles/goal-tool/src/native/**',
  'plugins/@dshfiles/tool-ask-user/src/native/**',
  'plugins/@dshfiles/ui-styles/src/vendor/**',
  'plugins/@dshfiles/tool-subagent/src/native/**',
  'plugins/@dshfiles/session-controller/src/host.ts',
  'plugins/@dshfiles/subprocess-local/src/host.ts',
  'plugins/@dshfiles/session-controller/typert/**',
  'plugins/@dshfiles/frame-layout/src/native/**',
  'plugins/@dshfiles/user-questions/src/native/**',
  'plugins/@dshfiles/workspace-nav/src/native/**',
  'plugins/@dshfiles/workspace-nav/src/host.ts',
  'plugins/@dshfiles/settings-models/src/native/**',
  'plugins/@dshfiles/settings-models/src/host.ts',
  'plugins/@dshfiles/settings-models/src/onboarding-*.ts',
  'plugins/@dshfiles/settings-models/src/css-modules.d.ts',
  'plugins/@dshfiles/settings-web-search/src/native/**',
  'plugins/@dshfiles/settings-web-search/src/host.ts',
  'plugins/@dshfiles/settings-web-search/src/css-modules.d.ts',
  'plugins/@dshfiles/schedule/src/native/**',
  'plugins/@dshfiles/schedule/src/host.ts',
  'plugins/@dshfiles/schedule/src/css-modules.d.ts',
  'plugins/@dshfiles/deliverables/src/native/**',
  'plugins/@dshfiles/deliverables/src/host.ts',
  'plugins/@dshfiles/deliverables/src/css-modules.d.ts',
  'plugins/@dshfiles/deliverables/src/changes.ts',
  'plugins/@dshfiles/deliverables/src/present-open.ts',
  'plugins/@dshfiles/deliverables/src/presented.ts',
  'plugins/@dshfiles/settings-subagent/src/native/**',
  'plugins/@dshfiles/settings-subagent/src/host.ts',
  'plugins/@dshfiles/settings-subagent/src/css-modules.d.ts',
  'plugins/@dshfiles/cordis-client-runner/src/native/**',
  'plugins/@dshfiles/cordis-client-runner/src/host.ts',
  'plugins/@dshfiles/cordis-cards/src/native/**',
  'plugins/@dshfiles/cordis-cards/src/host.ts',
  'plugins/@dshfiles/cordis-cards/src/css-modules.d.ts',
  'plugins/@dshfiles/agent-loop/src/native/**',
  'plugins/@dshfiles/sidebar-right/src/native/**',
  'plugins/@dshfiles/sidebar-terminal/src/native/**',
]

// A native fork's entry is its vendored index.ts, which the fork cannot rename; these files load it to host or test the fork's delta.
const astGrepNativeEntryImporters = [
  'plugins/@dshfiles/agent-loop/src/host.ts',
  'plugins/@dshfiles/agent-loop/tests/agent-loop.integration.test.ts',
  'plugins/@dshfiles/cordis-client-runner/tests/inspect-manifest.test.ts',
  'plugins/@dshfiles/cordis-cards/tests/inventory-read.test.ts',
  'plugins/@dshfiles/agent-loop/tests/output-limit-continuation.test.ts',
  'plugins/@dshfiles/agent-loop/tests/request-retry.test.ts',
  'plugins/@dshfiles/agent-loop/tests/tool-argument-limit.test.ts',
  'plugins/@dshfiles/sidebar-terminal/src/client-entry.ts',
  'plugins/@dshfiles/sidebar-terminal/src/registration.test.ts',
  'plugins/@dshfiles/tool-fs/src/read.test.ts',
  'plugins/@dshfiles/tool-subagent/src/live-model-selection.test.ts',
  'plugins/@dshfiles/tool-subagent/src/agent-selection.test.ts',
  'plugins/@dshfiles/tool-subagent/src/child-turn-guard.test.ts',
]

const ruleCapsSchema = Schema.Record(Schema.String, Schema.Number.check(Schema.isFinite()).check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)))
const capsSchema = Schema.Struct({ oxlint: ruleCapsSchema, 'ast-grep': ruleCapsSchema })

const oxlintReportSchema = Schema.Struct({
  diagnostics: Schema.Array(
    Schema.Struct({
      code: Schema.optionalKey(Schema.String),
      message: Schema.String,
      severity: Schema.String,
      filename: Schema.String,
      labels: Schema.optionalKey(Schema.Array(Schema.Struct({ span: Schema.Struct({ line: Schema.Number, column: Schema.Number }) }))),
    }),
  ),
})

const astGrepMatchSchema = Schema.Struct({
  ruleId: Schema.String,
  message: Schema.String,
  file: Schema.String,
  range: Schema.Struct({ start: Schema.Struct({ line: Schema.Number, column: Schema.Number }) }),
})

type Finding = { readonly rule: string; readonly message: string; readonly location: string }

const tool = Schema.decodeUnknownSync(Schema.Literals(['oxlint', 'ast-grep']))(process.argv[2])
const caps = ScriptJson.decodeJson(capsSchema, readFileSync(new URL('./lint-ratchet.json', import.meta.url), 'utf8'))[tool]

const run = (args: ReadonlyArray<string>): string => {
  const result = spawnSync('pnpm', ['exec', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (result.error) throw result.error
  return result.stdout
}

const readFindings = (): ReadonlyArray<Finding> => {
  if (tool === 'oxlint') {
    const output = run(['oxlint', ...lintRoots, '--config', '.oxlintrc.json', '--report-unused-disable-directives', '--format', 'json'])
    return ScriptJson.decodeJson(oxlintReportSchema, output).diagnostics.map(diagnostic => {
      const span = diagnostic.labels?.[0]?.span
      return {
        rule: diagnostic.severity === 'error' ? 'error' : (diagnostic.code ?? diagnostic.message),
        message: diagnostic.message,
        location: span ? `${diagnostic.filename}:${span.line}:${span.column}` : diagnostic.filename,
      }
    })
  }
  const output = run([
    'ast-grep',
    'scan',
    ...lintRoots,
    '--json=stream',
    ...[...astGrepBoundaries, ...astGrepVendored, ...astGrepNativeEntryImporters].map(path => `--globs=!${path}`),
  ])
  return output
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const match = ScriptJson.decodeJson(astGrepMatchSchema, line)
      return { rule: match.ruleId, message: match.message, location: `${match.file}:${match.range.start.line + 1}:${match.range.start.column + 1}` }
    })
}

const findingsByRule = new Map<string, Array<Finding>>()
for (const finding of readFindings()) findingsByRule.set(finding.rule, [...(findingsByRule.get(finding.rule) ?? []), finding])

let failed = false
for (const rule of [...new Set([...Object.keys(caps), ...findingsByRule.keys()])].sort()) {
  const findings = findingsByRule.get(rule) ?? []
  const cap = caps[rule] ?? 0
  if (findings.length > cap) {
    failed = true
    console.error(`${rule}: ${findings.length} findings, cap ${cap}`)
    for (const finding of findings) console.error(`  ${finding.location} ${finding.message}`)
    continue
  }
  if (findings.length < cap) console.log(`${rule}: ${findings.length} findings, cap ${cap}; lower the cap in scripts/lint-ratchet.json`)
}

const total = [...findingsByRule.values()].reduce((sum, findings) => sum + findings.length, 0)
console.log(`${tool}: ${total} findings across ${findingsByRule.size} rules`)
if (failed) process.exit(1)
