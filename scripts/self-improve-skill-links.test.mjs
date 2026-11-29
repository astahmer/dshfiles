import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

// Exercise the shipped skill, not a synthetic link fixture: moving skills can
// leave valid-looking relative paths pointing outside the plugin tree.
test('plugin-state flow ownership reference reaches the documented section', async () => {
  const skillUrl = new URL('../.agents/skills/plugin-state/SKILL.md', import.meta.url)
  const skill = await readFile(skillUrl, 'utf8')
  const target = /\[state ownership\]\(([^)]+)\)/.exec(skill)?.[1]
  assert.ok(target, 'the flow-ownership guidance must link to its reference')
  const referenceUrl = new URL(target, skillUrl)
  assert.equal(referenceUrl.hash, '#one-owner-per-flow')
  referenceUrl.hash = ''
  const reference = await readFile(referenceUrl, 'utf8')
  assert.match(reference, /^## One owner per flow$/m)
})
