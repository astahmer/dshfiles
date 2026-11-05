import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { SecretReferenceResolver } from '@dshfiles/credential-port/effect'
import { HostContext, tracerLayer } from '@dshfiles/dshx/effect'
import { DshChildProcessSpawner } from '@dshfiles/dshx/effect/child-process-spawner'
import { Settings } from '@dshfiles/dshx/effect/settings'
import { createTestHost } from '@dshfiles/dshx/testing'
import { recordSpans } from '@dshfiles/dshx/tracing'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { afterEach, expect, it, vi } from 'vitest'
import { PROBE_PATH, Router } from './router.js'
import { type PublicAccessSettings, publicAccessSettings } from './settings.js'
import { Tunnel } from './tunnel.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise(resolve => server.close(() => resolve())))
  // SAFETY: a TCP server listening on a port reports an AddressInfo.
  return (server.address() as AddressInfo).port
}

const defaults: PublicAccessSettings = {
  provider: 'off',
  port: 0,
  manualUrl: '',
  cloudflaredPath: 'cloudflared',
  cloudflareToken: '',
  cloudflareHostname: '',
  tailscalePath: 'tailscale',
  tailscaleHttpsPort: 443,
}

const fixture = async (patch: Partial<PublicAccessSettings>) => {
  const host = await createTestHost()
  cleanups.push(() => host.dispose())
  await host.ctx.plugin(LocalSubprocessRuntime)
  const layer = Tunnel.layer.pipe(
    Layer.provideMerge(Router.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        Settings.layerTest(publicAccessSettings.namespace, { ...defaults, ...patch }),
        SecretReferenceResolver.layerTest(undefined),
        DshChildProcessSpawner.layer,
      ),
    ),
    Layer.provide(HostContext.layer({ ctx: host.ctx, packageId: '@dshfiles/public-access' })),
    Layer.provideMerge(tracerLayer),
  )
  const runtime = ManagedRuntime.make(layer)
  cleanups.push(() => runtime.dispose())
  const run = <A, E>(effect: Effect.Effect<A, E, Router | Tunnel>) => runtime.runPromise(effect)
  let port = 0
  await vi.waitFor(async () => {
    const status = await run(Effect.flatMap(Router, router => router.status))
    expect(status.state).toBe('listening')
    port = status.port ?? 0
  })
  return { run, router: `http://127.0.0.1:${String(port)}` }
}

it('publishes only registered prefixes, forwards them with their path, and answers the probe', async () => {
  const seen: string[] = []
  const service = createServer((request, response) => {
    seen.push(`${request.method ?? ''} ${request.url ?? ''} ${request.headers['x-forwarded-proto'] ?? ''}`)
    response.writeHead(201, { 'content-type': 'application/json' }).end('{"ok":true}')
  })
  const servicePort = await listen(service)
  const { run, router } = await fixture({})

  expect((await fetch(`${router}/hooks/abc`, { method: 'POST' })).status).toBe(404)
  await run(
    Effect.flatMap(Router, r => r.expose({ prefix: '/hooks', target: `http://127.0.0.1:${String(servicePort)}`, owner: '@acme/events', leaseMs: 60_000 })),
  )

  const recorder = recordSpans()
  const forwarded = await fetch(`${router}/hooks/abc?x=1`, { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } })
  expect(forwarded.status).toBe(201)
  await vi.waitFor(() =>
    expect(recorder.span('public access route').attributes).toMatchObject({ 'dshx.public_access.routed': true, 'dshx.public_access.prefix': '/hooks' }),
  )
  recorder.stop()
  expect(await forwarded.json()).toEqual({ ok: true })
  expect(seen).toEqual(['POST /hooks/abc?x=1 https'])
  expect((await fetch(`${router}/hooksx`)).status).toBe(404)
  expect((await fetch(`${router}/api/sessions`)).status).toBe(404)

  const nonce = await run(Effect.map(Router, r => r.nonce))
  expect(await (await fetch(`${router}${PROBE_PATH}`)).text()).toBe(nonce)

  await run(Effect.flatMap(Router, r => r.withdraw({ prefix: '/hooks', owner: '@acme/events' })))
  expect((await fetch(`${router}/hooks/abc`, { method: 'POST' })).status).toBe(404)
})

it('reads the quick tunnel URL from cloudflared and points it at the router', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'public-access-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const fake = join(dir, 'cloudflared')
  const argsFile = join(dir, 'args')
  await writeFile(fake, `#!/bin/sh\necho "$@" > ${JSON.stringify(argsFile)}\necho "INF |  https://brave-fake-route.trycloudflare.com  |" >&2\nexec sleep 60\n`)
  await chmod(fake, 0o755)
  const { run, router } = await fixture({ provider: 'cloudflare-quick', cloudflaredPath: fake })
  await vi.waitFor(
    async () => {
      const status = await run(Effect.flatMap(Tunnel, tunnel => tunnel.status))
      expect(status).toMatchObject({ provider: 'cloudflare-quick', publicUrl: 'https://brave-fake-route.trycloudflare.com' })
    },
    { timeout: 10_000 },
  )
  const { readFile } = await import('node:fs/promises')
  expect((await readFile(argsFile, 'utf8')).trim()).toBe(`tunnel --no-autoupdate --url ${router}`)
})

it('stops waiting when Tailscale asks for Funnel approval and shows the approval link', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'public-access-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const fake = join(dir, 'tailscale')
  // Real tailscale 1.104 prints this and then blocks until the admin allows Funnel.
  await writeFile(
    fake,
    '#!/bin/sh\necho\necho "Funnel is not enabled on your tailnet."\necho "To enable, visit:"\necho\necho "         https://login.tailscale.com/f/funnel?node=abc123"\nexec sleep 60\n',
  )
  await chmod(fake, 0o755)
  const started = Date.now()
  const { run } = await fixture({ provider: 'tailscale-funnel', tailscalePath: fake })
  await vi.waitFor(
    async () => {
      const status = await run(Effect.flatMap(Tunnel, tunnel => tunnel.status))
      expect(status.state).toBe('failed')
      expect(status.message).toContain('https://login.tailscale.com/f/funnel?node=abc123')
    },
    { timeout: 10_000 },
  )
  expect(Date.now() - started).toBeLessThan(10_000)
})

it('says how to install cloudflared when it is missing, and how to set a manual URL', async () => {
  const missing = await fixture({ provider: 'cloudflare-quick', cloudflaredPath: '/nonexistent/cloudflared' })
  await vi.waitFor(async () => {
    const status = await missing.run(Effect.flatMap(Tunnel, tunnel => tunnel.status))
    expect(status.state).toBe('failed')
    expect(status.message).toMatch(/cloudflared was not found|did not start/)
  })
  const manual = await fixture({ provider: 'manual', manualUrl: 'http://plain.example' })
  await vi.waitFor(async () => {
    const status = await manual.run(Effect.flatMap(Tunnel, tunnel => tunnel.status))
    expect(status).toMatchObject({ state: 'failed' })
    expect(status.message).toContain('https')
  })
})
