/**
 * Refreshes the captured GitHub answers the decoder tests replay. Skipped unless `PRV_CAPTURE=1`; it runs the real
 * queries through the signed-in gh against public cli/cli pull requests only:
 *
 *   PRV_CAPTURE=1 pnpm --dir plugins/@dshfiles/pull-request-viewer exec vitest run tests/capture-fixtures.test.ts
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { describe, it } from 'vitest'
import { GitHubRead } from '../src/github-read.js'

const FIXTURES = new URL('./fixtures/', import.meta.url)
const gh = (args: readonly string[]): string => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })

/** The answers name the signed-in account as `viewer`; fixtures name `octocat` instead. */
const scrubViewer = (text: string): string => text.replace(/"viewer":\s*\{\s*"login":\s*"[^"]*"\s*\}/gu, '"viewer":{"login":"octocat"}')
const save = (name: string, text: string): void => writeFileSync(new URL(name, FIXTURES), `${JSON.stringify(JSON.parse(scrubViewer(text)), null, 1)}\n`)

describe.skipIf(process.env['PRV_CAPTURE'] !== '1')('capture GitHub fixtures', () => {
  it('captures a search, sizes, two pull requests and a files page', () => {
    save(
      'search-cli.json',
      gh(['api', 'graphql', '-f', `query=${GitHubRead.searchQuery()}`, '-f', 'q=is:pr repo:cli/cli is:open archived:false sort:updated-desc', '-F', 'first=8']),
    )
    // The review search's answer in the journeys: the first two rows of the same search.
    save(
      'review-cli.json',
      gh(['api', 'graphql', '-f', `query=${GitHubRead.searchQuery()}`, '-f', 'q=is:pr repo:cli/cli is:open archived:false sort:updated-desc', '-F', 'first=2']),
    )
    save(
      'stats-cli.json',
      gh([
        'api',
        'graphql',
        '-f',
        `query=${GitHubRead.statsQuery([
          { owner: 'cli', name: 'cli', number: 9000 },
          { owner: 'cli', name: 'cli', number: 15108 },
        ])}`,
      ]),
    )
    for (const number of [9000, 15108])
      save(
        `detail-cli-${String(number)}.json`,
        gh(['api', 'graphql', '-f', `query=${GitHubRead.detailQuery}`, '-f', 'owner=cli', '-f', 'name=cli', '-F', `number=${String(number)}`]),
      )
    save('files-cli-9000.json', gh(['api', 'repos/cli/cli/pulls/9000/files?per_page=100&page=1']))
  }, 120_000)
})
