import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const hash = value => createHash('sha256').update(value).digest('hex')
const read = relative => readFileSync(new URL(relative, import.meta.url))
const source = read('../../../../tooling/dshx/e2e/fixtures/tool-schemas.json')
const supplement = read('./additional-schemas.json')
const { schemas, hostBundles } = JSON.parse(source)
const seed = 'dsh-maintainer-tool-discovery-v1'
const sources =
  /^(ai_accounts_|apply_patch$|jj_|traces_|pull_request_|multi_host_|workspace_|project_|secret_|model_handoff_|backlog_|request_|sessions?_|plugin_)/u
const excluded = new Set(['backlog_export', 'backlog_sync_connection_save'])
const mandatory = new Set(
  `ai_accounts_quota ai_accounts_refresh_quota apply_patch jj_details jj_thread_destination jj_thread_isolate jj_thread_rebase jj_prepare_action jj_confirm_action traces_status traces_search traces_get traces_clear traces_search_logs pull_request_search pull_request_create pull_request_list multi_host_project_origins multi_host_open_folder multi_host_clone_project workspace_folder_browser_list model_handoff_context_window secret_get secret_reference_status secret_run`.split(
    ' ',
  ),
)
const fixed = schemas.filter(tool => mandatory.has(tool.name))
if (fixed.length !== mandatory.size) throw new Error('A mandatory schema is absent from the public fixture')
const supplemental = JSON.parse(supplement)
const sample = schemas
  .filter(tool => sources.test(tool.name) && !mandatory.has(tool.name) && !excluded.has(tool.name))
  .map(tool => ({ key: hash(`${seed}:${tool.name}`), tool }))
  .sort((a, b) => a.key.localeCompare(b.key))
  .slice(0, 120 - supplemental.length - fixed.length)
  .map(({ tool }) => tool)
const selected = [...fixed, ...sample, ...supplemental].sort((a, b) => a.name.localeCompare(b.name, 'en'))
for (const tool of selected) {
  const encoded = JSON.stringify(tool)
  if (/\/(?:home|Users|mnt)\/|(?:192\.168|10\.0)\.\d+\.\d+|\d{17,20}|https?:\/\/[^\s\\"]+|@[^\s@]+\.[a-z]{2,}/iu.test(encoded)) {
    throw new Error(`Review possible deployment-specific data in ${tool.name}`)
  }
}
if (new Set(selected.map(tool => tool.name)).size !== 120) throw new Error('Expected exactly 120 unique schemas')
const frozen = {
  seed,
  sourceSha256: hash(source),
  supplementsSha256: hash(supplement),
  sourceTools: schemas.length,
  sourceHostBundles: hostBundles,
  catalogSha256: hash(JSON.stringify(selected)),
  schemas: selected,
}
const contents = `${JSON.stringify(frozen, null, 2)}\n`
const file = new URL('./catalog.json', import.meta.url)
if (process.argv.includes('--write')) writeFileSync(file, contents)
else if (JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))) !== JSON.stringify(frozen)) throw new Error('Catalog changed; review before re-freezing')
