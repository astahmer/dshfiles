import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const skill = readFileSync(new URL('../.agents/skills/dshfiles-changelog/SKILL.md', import.meta.url), 'utf8')

test('changelog skill has focused discovery frontmatter and bounded report shape', () => {
  const frontmatter = /^---\nname: ([^\n]+)\ndescription: ([^\n]+)\n---\n/.exec(skill)
  assert.ok(frontmatter)
  assert.equal(frontmatter[1], 'dshfiles-changelog')
  assert.match(frontmatter[2], /delta since a previous report/)
  assert.ok(skill.trimEnd().split('\n').length < 60)
  assert.deepEqual(
    [...skill.matchAll(/^### (.+)$/gm)].map(match => match[1]),
    ['TL;DR', 'Done in window', 'In flight', 'Not finished / blocked', 'Remaining most important'],
  )
})

test('changelog skill retains evidence and publication boundaries', () => {
  for (const required of [
    'current remote main',
    'mergedAt',
    'mergeCommit',
    '(start, end]',
    'idempotency',
    'tracker-dependent claims **unverified**',
    'PUSHED',
    'NOT_PUSHED',
    'CONFLICTS',
    'next wake',
    'Resume here',
    'exact current main SHA',
    'diagnostic/root fix',
    'not installed live',
    'before exercising it',
    'No secrets',
  ])
    assert.ok(skill.includes(required), required)
  assert.match(skill, /Never snapshot, rebase, push, abandon or close/)
})

test('source links are canonical Discord permalinks with the exact source message', () => {
  const links = [...skill.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1])
  assert.equal(links.length, 2)
  for (const link of links) {
    const url = new URL(link)
    assert.equal(url.origin, 'https://discord.com')
    assert.equal(url.pathname, '/channels/174169014568878080/1568259562199457932/1576608847819448350')
    assert.equal(url.search, '')
  }
  assert.ok(skill.includes('1576608847462662309'))
})
