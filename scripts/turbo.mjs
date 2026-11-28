import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { turboCacheDir } from './turbo-cache.mjs'

// Turbo's default is ten concurrent tasks; the plugin suites spawn real jj, git, node and Playwright and start failing
// each other's timers above four on this machine class. Explicit TURBO_CONCURRENCY still wins.
const inCi = !['', '0', 'false'].includes(process.env.CI ?? '')
// A CI runner is small and shared: two plugin suites at once already OOM-kills the vitest fork that mounts a real Host.
const concurrency = process.env.TURBO_CONCURRENCY ?? (inCi ? '1' : String(Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))))

// Package scripts and the supervisor start turbo through here so every JJ workspace shares one cache, inside or
// outside the Nix dev shell; a thread workspace with its own empty cache rebuilds everything once.
// Windows only has turbo.cmd/.ps1 shims, which spawn cannot run without a shell; run the package's JS entry instead.
const [command, prefix] = process.platform === 'win32' ? [process.execPath, [createRequire(import.meta.url).resolve('turbo/bin/turbo')]] : ['turbo', []]

// A wrapper package's build (dshfiles-plugins, dshx-workspace) starts its own turbo over packages an unfiltered outer
// `turbo run build` already builds. Inside that outer task (turbo sets TURBO_HASH) the nested run would build dshx a
// second time into the same dist/ at once, and one of them failed. --skip-inside-turbo leaves the work to the outer run;
// called directly (`pnpm --dir plugins run build`, checkout sync) it builds as before.
const args = process.argv.slice(2)
const skipInside = args[0] === '--skip-inside-turbo'
if (skipInside) args.shift()
if (skipInside && (process.env.TURBO_HASH ?? '') !== '') {
  console.log('turbo: the outer turbo run builds these packages; skipping the nested run.')
  process.exit(0)
}
const child = spawn(command, [...prefix, ...args], {
  stdio: 'inherit',
  env: { ...process.env, TURBO_CACHE_DIR: turboCacheDir(), TURBO_CONCURRENCY: concurrency },
})
child.once('error', error => {
  console.error(`turbo: ${error.message}`)
  process.exitCode = 1
})
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal === null ? 1 : 128)
})
