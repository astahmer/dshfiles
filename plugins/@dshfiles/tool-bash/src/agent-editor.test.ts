import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_EDITOR_GUARD, AGENT_EDITOR_VARIABLES, agentEditorEnv } from './agent-editor.ts'

const run = promisify(execFile)

/** The guard as git and jj actually run it: the editor command, then the path to edit. */
const runGuard = async (path: string): Promise<{ code: number; stderr: string }> => {
  try {
    const { stderr } = await run('/bin/sh', ['-c', `${AGENT_EDITOR_GUARD} ${path}`])
    return { code: 0, stderr }
  } catch (error) {
    // SAFETY: promisify(execFile) rejects with the child_process execFile error, which carries the exit code and stderr.
    const failure = error as { code?: number; stderr?: string }
    return { code: failure.code ?? -1, stderr: failure.stderr ?? '' }
  }
}

describe('agent shell editor guard', () => {
  let directory: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'dshfiles-editor-guard-'))
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('points every editor variable at the same command', () => {
    const env = agentEditorEnv(AGENT_EDITOR_GUARD)
    expect(Object.keys(env).sort()).toEqual(['EDITOR', 'GIT_EDITOR', 'JJ_EDITOR', 'VISUAL'])
    for (const name of AGENT_EDITOR_VARIABLES) expect(env[name]).toBe(AGENT_EDITOR_GUARD)
  })

  it('exports nothing when the deployment turns the guard off', () => {
    expect(agentEditorEnv(false)).toEqual({})
  })

  it('fails the editor command instead of hanging, and names the recovery path', async () => {
    const { code, stderr } = await runGuard(join(directory, 'JJDESCRIPTION'))
    expect(code).toBe(1)
    expect(stderr.trim()).toBe('no interactive editor in an agent shell: pass -m / --message')
  })

  it('ignores the path the tool appends, even one with spaces', async () => {
    const { code, stderr } = await runGuard(`"${join(directory, 'a message with spaces.txt')}"`)
    expect(code).toBe(1)
    expect(stderr.trim()).toContain('pass -m / --message')
  })
})
