import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeAccountService, createClaudeAccountService } from './claude-account.js'
import { CredentialModel } from './credentials.js'

const deferred = () => {
  let resolve = (): void => undefined
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, resolve }
}

describe('Claude Code login', () => {
  let configDir: string
  const login = (accessToken: string): void =>
    writeFileSync(join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: accessToken, expiresAt: 0 } }))

  beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), 'claude-config-'))
  })
  afterEach(() => rmSync(configDir, { recursive: true, force: true }))

  it('tells a signed-out Claude Code apart from a missing login', async () => {
    login('')
    const request = { configDir, keyEnv: '', now: Date.now(), resolveCredential: async () => '' }
    await expect(claudeAccountService.resolveInferenceToken(request)).rejects.toThrow('Claude Code is signed out on this machine')
    expect(await claudeAccountService.describeAuth(request)).toMatchObject({ signedIn: false, detail: expect.stringContaining('claude auth login') })
  })

  it('keeps an idle account signed in while Claude Code can still renew its lapsed access token', async () => {
    const now = 10_000_000
    const stored = (oauth: object): void => writeFileSync(join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: oauth }))
    const service = createClaudeAccountService({
      readFile,
      readKeyFromEnv: CredentialModel.readKeyFromEnv,
      readKeychainSecret: async () => undefined,
      now: () => now,
      fetch: async () => {
        throw new Error('a lapsed access token must not be sent')
      },
    })
    const request = { configDir, keyEnv: '', now, resolveCredential: async () => '' }

    stored({ accessToken: 'sk-ant-oat-test', refreshToken: 'r', expiresAt: now - 1, refreshTokenExpiresAt: now + 1 })
    expect(await service.describeAuth(request)).toMatchObject({ signedIn: true, detail: undefined })
    expect(await service.readUsage(configDir)).toMatchObject({ status: 'error', message: expect.stringContaining('next Claude Code turn') })

    stored({ accessToken: 'sk-ant-oat-test', refreshToken: 'r', expiresAt: now - 1, refreshTokenExpiresAt: now - 1 })
    expect(await service.describeAuth(request)).toMatchObject({ signedIn: false, detail: expect.stringContaining('has expired') })
    expect(await service.readUsage(configDir)).toMatchObject({ status: 'unauthenticated' })

    stored({ accessToken: 'sk-ant-oat-test', expiresAt: now - 1 })
    expect(await service.describeAuth(request)).toMatchObject({ signedIn: false })
  })
})

describe('Claude usage reads', () => {
  it('serves one reading to every caller and backs off after a 429, showing the last reading', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'claude-usage-'))
    writeFileSync(
      join(configDir, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat-test', refreshToken: 'r', expiresAt: 9_999_999_999_999 } }),
    )
    let now = 1_000_000
    const answers: Response[] = []
    let requests = 0
    const service = createClaudeAccountService({
      readFile,
      readKeyFromEnv: CredentialModel.readKeyFromEnv,
      readKeychainSecret: async () => undefined,
      now: () => now,
      fetch: async () => {
        requests += 1
        const answer = answers.shift()
        if (answer === undefined) throw new Error('unexpected usage request')
        return answer
      },
    })
    const usage = new Response(JSON.stringify({ five_hour: { utilization: 31, resets_at: '2026-10-08T15:00:00Z' } }), { status: 200 })

    answers.push(usage)
    const first = await service.readUsage(configDir)
    now += 30_000
    const reused = await service.readUsage(configDir)
    expect(first.status).toBe('ok')
    expect(requests).toBe(1)
    // A refresh answered from the shared reading stays dated when it was really read.
    expect(first).toMatchObject({ readAt: 1_000_000, nextReadAt: 1_120_000 })
    expect(reused).toMatchObject({ readAt: 1_000_000, nextReadAt: 1_120_000 })
    expect(reused.readFailure).toBeUndefined()
    now -= 30_000

    now += 3 * 60_000
    answers.push(new Response('{}', { status: 429, headers: { 'retry-after': '60' } }))
    const limited = await service.readUsage(configDir)
    now += 30_000
    await service.readUsage(configDir)
    expect(requests).toBe(2)
    expect(limited).toMatchObject({
      status: 'ok',
      windows: first.windows,
      message: expect.stringContaining('min ago'),
      readAt: 1_000_000,
      nextReadAt: 1_000_000 + 3 * 60_000 + 60_000,
      readFailure: { status: 'rate-limited' },
    })

    now += 31_000
    answers.push(new Response('{}', { status: 500 }))
    await service.readUsage(configDir)
    expect(requests).toBe(3)
    rmSync(configDir, { recursive: true, force: true })
  })

  it('keeps a shared usage read alive when the caller that started it cancels', async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'claude-usage-'))
    writeFileSync(
      join(configDir, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat-test', refreshToken: 'r', expiresAt: 9_999_999_999_999 } }),
    )
    const usage = new Response(JSON.stringify({ five_hour: { utilization: 31, resets_at: '2026-10-08T15:00:00Z' } }), { status: 200 })
    const started = deferred()
    const release = deferred()
    let requests = 0
    const service = createClaudeAccountService({
      readFile,
      readKeyFromEnv: CredentialModel.readKeyFromEnv,
      readKeychainSecret: async () => undefined,
      now: () => 1_000_000,
      fetch: async (_url, init) => {
        requests += 1
        started.resolve()
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')), { once: true })
          void release.promise.then(() => resolve(usage))
        })
      },
    })
    const controller = new AbortController()
    const cancelled = service.readUsage(configDir, controller.signal)
    const shared = service.readUsage(configDir)
    await started.promise
    controller.abort()
    release.resolve()
    expect((await shared).status).toBe('ok')
    expect((await cancelled).status).toBe('error')
    expect(requests).toBe(1)
    rmSync(configDir, { recursive: true, force: true })
  })
})
