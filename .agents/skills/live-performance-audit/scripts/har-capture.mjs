// The historical filename remains an entry point, but this collector never creates a HAR.
import { existsSync, mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as pause } from 'node:timers/promises'

const require = createRequire(new URL('../../../../tooling/dshx/package.json', import.meta.url))
const apiPattern = /^\/api\/(?:dshx-[0-9a-f]{8}\/[A-Za-z][A-Za-z0-9_-]*|[A-Za-z][A-Za-z0-9_-]*\/[A-Za-z][A-Za-z0-9_-]*)$/
const publicAssets = /^\/(?:assets|plugins)\/[A-Za-z0-9_./-]+$/
const batchPath = '/api/dshx-batch'
const types = new Set(['Document', 'Script', 'Stylesheet', 'Image', 'Font', 'XHR', 'Fetch', 'EventSource'])
const stages = new Set(['cold', 'reload', 'palette', 'switch'])
const positive = n => (Number.isFinite(n) && n >= 0 ? n : null)
const ms = value => (positive(value) === null ? null : Math.round(value))
const browserStats = dom => ({
  domNodes: ms(dom?.domNodes),
  sidebarRows: ms(dom?.sidebarRows),
  composerVisible: dom?.composerVisible === true,
  bootEntries: ms(dom?.bootEntries),
  domContentLoadedMs: ms(dom?.domContentLoadedMs),
  paints: { 'first-paint': ms(dom?.paints?.['first-paint']), 'first-contentful-paint': ms(dom?.paints?.['first-contentful-paint']) },
  longTasks: ms(dom?.longTasks),
  longTaskMs: ms(dom?.longTaskMs),
  longestTaskMs: ms(dom?.longestTaskMs),
})
const statistics = values => {
  const sorted = values.filter(value => value !== null).sort((a, b) => a - b)
  const q = p => (sorted.length ? ms(sorted[Math.ceil(sorted.length * p) - 1]) : null)
  return { n: sorted.length, p50: q(0.5), p95: q(0.95), max: sorted.length ? ms(sorted.at(-1)) : null }
}

/** Project CDP events immediately. No URL, request payload, header, DOM text, or raw event enters the retained rows. */
export function createCensus(origin, apiPaths) {
  let rows = []
  const inFlight = new Map()
  let dropped = 0
  let blocked = 0
  let blockedSocket = 0
  const methods = new Map()
  return {
    started(id, { request, redirectResponse, timestamp, type }) {
      const previous = inFlight.get(id)
      if (redirectResponse && previous) {
        previous.status = redirectResponse.status
        previous.end = timestamp
      }
      inFlight.delete(id)
      if (rows.length >= 10_000) {
        dropped++
        return
      }
      const url = new URL(request.url)
      const label = url.origin === origin && (apiPaths.has(url.pathname) || url.pathname === batchPath) ? url.pathname : null
      const row = { type: types.has(type) ? type : 'other', label, start: timestamp, end: null, status: null, preSend: null, ttfb: null, decoded: 0, wire: 0 }
      rows.push(row)
      inFlight.set(id, row)
    },
    response(id, { status, timing }) {
      const row = inFlight.get(id)
      if (!row) return
      row.status = status
      row.preSend = positive(timing?.sendStart)
      row.ttfb = row.preSend === null ? null : positive(timing?.receiveHeadersStart - timing.sendEnd)
    },
    data(id, decoded) {
      const row = inFlight.get(id)
      if (row) row.decoded += positive(decoded) ?? 0
    },
    ended(id, timestamp, wire) {
      const row = inFlight.get(id)
      if (!row) return
      row.end = timestamp
      row.wire = positive(wire) ?? 0
      inFlight.delete(id)
    },
    countMethods(paths) {
      for (const path of paths) if (apiPaths.has(path)) methods.set(path, (methods.get(path) ?? 0) + 1)
    },
    block(socket = false) {
      if (socket) blockedSocket++
      else blocked++
    },
    report(stage, dom) {
      if (!stages.has(stage)) throw Error('Unknown capture stage.')
      const summarize = list => ({
        requests: list.length,
        completed: list.filter(r => r.end !== null).length,
        responses: list.filter(r => r.status !== null).length,
        statusCounts: Object.fromEntries(
          [...new Set(list.flatMap(row => (Number.isInteger(row.status) ? [row.status] : [])))].map(status => [
            status,
            list.filter(row => row.status === status).length,
          ]),
        ),
        decodedBytes: list.reduce((n, r) => n + r.decoded, 0),
        wireBytes: list.reduce((n, r) => n + r.wire, 0),
        elapsedMs: statistics(list.map(r => (r.end === null ? null : (r.end - r.start) * 1000))),
        preSendMs: statistics(list.map(r => r.preSend)),
        ttfbMs: statistics(list.map(r => r.ttfb)),
      })
      return {
        stage,
        ...summarize(rows),
        script: summarize(rows.filter(r => r.type === 'Script')),
        ...browserStats(dom),
        dropped,
        blocked,
        blockedSocket,
        api: Object.fromEntries(
          [...new Set(rows.flatMap(r => (r.label ? [r.label] : [])))].map(label => [label, summarize(rows.filter(r => r.label === label))]),
        ),
        forwardedCalls: Object.fromEntries(methods),
      }
    },
    reset() {
      rows = []
      inFlight.clear()
      methods.clear()
      dropped = blocked = blockedSocket = 0
    },
  }
}

function info() {
  const long = []
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) if (long.length < 2000) long.push(e.duration)
  }).observe({ type: 'longtask', buffered: true })
  window.__dshCensus = () => {
    const composer = document.querySelector('[contenteditable="true"][role="textbox"]')
    const nav = performance.getEntriesByType('navigation')[0]
    const result = {
      domNodes: document.getElementsByTagName('*').length,
      sidebarRows: document.querySelectorAll('[data-thread-main-action]').length,
      composerVisible: composer?.checkVisibility() ?? false,
      bootEntries: Array.isArray(window.__DSH_BOOT__?.entries) ? window.__DSH_BOOT__.entries.length : null,
      paints: Object.fromEntries(
        performance
          .getEntriesByType('paint')
          .filter(p => p.name === 'first-paint' || p.name === 'first-contentful-paint')
          .map(p => [p.name, Math.round(p.startTime)]),
      ),
      domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
      longTasks: long.length,
      longTaskMs: Math.round(long.reduce((a, b) => a + b, 0)),
      longestTaskMs: Math.round(Math.max(0, ...long)),
    }
    long.length = 0
    return result
  }
}

export async function collect({ launch, origin, chrome, readApi = [], seconds = 10, reloads = 0, palette = false, switches = 0 }) {
  const launchUrl = new URL(launch)
  if (launchUrl.origin !== origin || !['http:', 'https:'].includes(launchUrl.protocol) || launchUrl.username || launchUrl.password)
    throw Error('Launch origin does not match the verified Host.')
  if (!readApi.every(path => apiPattern.test(path))) throw Error('Use exact read-only /api/<channel>/<method> paths.')
  if (statfsSync('/dev/shm').type !== 0x01021994) throw Error('The browser profile requires a Linux tmpfs.')
  // Playwright API debugging prints navigation URLs and locators before our own error handler runs.
  for (const key of ['DEBUG', 'PWDEBUG']) delete process.env[key]
  const { chromium } = require('@playwright/test')
  const scratch = mkdtempSync('/dev/shm/dsh-perf-')
  const safeApi = new Set(readApi)
  const census = createCensus(origin, safeApi)
  let context
  try {
    context = await chromium.launchPersistentContext(join(scratch, 'chrome'), {
      executablePath: chrome,
      headless: true,
      viewport: { width: 1440, height: 900 },
      serviceWorkers: 'block',
      env: { PATH: process.env.PATH, HOME: scratch, XDG_CONFIG_HOME: scratch, XDG_CACHE_HOME: scratch, XDG_DATA_HOME: scratch, TMPDIR: scratch },
      args: ['--disable-breakpad', '--disable-crash-reporter', '--disable-background-networking', '--metrics-recording-only'],
    })
    await context.routeWebSocket('**/*', socket => {
      census.block(true)
      socket.close()
    })
    await context.addInitScript(info)
    const page = context.pages()[0] ?? (await context.newPage())
    context.on('page', popup => {
      if (popup !== page) void popup.close().catch(() => {})
    })
    const cdp = await context.newCDPSession(page)
    // Playwright routing sees only the first URL in a redirect chain. CDP Fetch guards each hop.
    let unguarded = false
    cdp.on('Fetch.requestPaused', ({ request, requestId }) => {
      guard(request, requestId).catch(() => {
        unguarded = true
        void context.close().catch(() => {})
      })
    })
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
    async function guard(request, requestId) {
      const url = new URL(request.url)
      const method = request.method
      const allow = () => cdp.send('Fetch.continueRequest', { requestId })
      const deny = () => {
        census.block()
        return cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
      }
      if (url.origin !== origin) return deny()
      if (
        method === 'GET' &&
        (url.href === launchUrl.href || (url.search === '' && (url.pathname === '/' || url.pathname === '/favicon.ico' || publicAssets.test(url.pathname))))
      )
        return allow()
      if (url.search !== '' || (method !== 'GET' && method !== 'POST')) return deny()
      if (safeApi.has(url.pathname)) {
        census.countMethods([url.pathname])
        return allow()
      }
      if (method !== 'POST' || url.pathname !== batchPath) return deny()
      // Discard all caller input; only verify every route in a batch before forwarding any of it.
      let calls
      try {
        calls = JSON.parse(request.postData)?.entries?.map(entry => `/api/${entry.endpoint}`)
      } catch {
        return deny()
      }
      if (!Array.isArray(calls) || calls.length === 0 || calls.length > 200 || !calls.every(path => safeApi.has(path))) return deny()
      census.countMethods(calls)
      return allow()
    }
    await cdp.send('Network.enable', { maxPostDataSize: 0 })
    cdp.on('Network.requestWillBeSent', event => census.started(event.requestId, event))
    cdp.on('Network.responseReceived', event => census.response(event.requestId, event.response))
    cdp.on('Network.dataReceived', event => census.data(event.requestId, event.dataLength))
    cdp.on('Network.loadingFinished', event => census.ended(event.requestId, event.timestamp, event.encodedDataLength))
    cdp.on('Network.loadingFailed', event => census.ended(event.requestId, event.timestamp, 0))
    const phases = []
    const observe = async stage => {
      await pause(seconds * 1000)
      const dom = await page.evaluate(() => window.__dshCensus())
      phases.push(census.report(stage, dom))
      census.reset()
    }
    await page.goto(launchUrl.href, { waitUntil: 'domcontentloaded', timeout: 25_000 })
    await observe('cold')
    for (let run = 0; run < reloads; run++) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 25_000 })
      await observe('reload')
    }
    if (palette) {
      await page.keyboard.press('Control+k')
      await observe('palette')
    }
    for (let index = 0; index < switches; index++) {
      await page
        .locator('[data-thread-main-action]')
        .nth(index)
        .click({ position: { x: 30, y: 10 }, timeout: 5_000 })
      await observe('switch')
    }
    if (unguarded) throw Error('Browser request gate failed.')
    return { schema: 'dsh-browser-census/v1', guarded: true, cacheComparison: false, browser: context.browser()?.version() ?? null, phases }
  } finally {
    try {
      await context?.close()
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}

export async function main(workload = 'load') {
  try {
    if (['DUMP', 'MATCH', 'PROFILE_DIR'].some(key => process.env[key] !== undefined)) throw Error('Legacy private-content capture flags are not supported.')
    const { values } = parseArgs({
      options: {
        origin: { type: 'string' },
        chrome: { type: 'string' },
        'read-api': { type: 'string', multiple: true },
        seconds: { type: 'string', default: '10' },
        out: { type: 'string' },
        count: { type: 'string', default: '1' },
        palette: { type: 'boolean' },
      },
    })
    const { origin, chrome } = values
    const seconds = Number(values.seconds)
    const count = Number(values.count)
    if (values.out && !values.out.endsWith('.json')) throw Error('Choose a metadata JSON output, not a HAR.')
    if (
      !origin ||
      !chrome ||
      !existsSync(chrome) ||
      !Number.isInteger(seconds) ||
      seconds < 1 ||
      seconds > 60 ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 5
    )
      throw Error('Invalid arguments.')
    if (workload === 'switch' && !values['read-api']?.length) throw Error('Switches require a reviewed synthetic-fixture read allowlist.')
    const launch = process.env.LAUNCH_URL ?? readFileSync(join(process.env.HOME, '.dsh/runtime/web-url'), 'utf8').trim()
    const result = await collect({
      launch,
      origin,
      chrome,
      readApi: values['read-api'],
      seconds,
      reloads: workload === 'reload' ? count : 0,
      switches: workload === 'switch' ? count : 0,
      palette: values.palette,
    })
    const json = JSON.stringify(result, null, 2) + '\n'
    if (values.out) writeFileSync(values.out, json, { mode: 0o600, flag: 'wx' })
    process.stdout.write(json)
  } catch {
    // A browser error can embed the launch token, URL, title or selector trace. Never echo it.
    console.error(
      'Metadata census failed. Use --origin <verified origin> --chrome <executable> [--seconds 1..60] [--count 1..5] [--read-api /api/channel/method] [--out new-census.json]. Use synthetic fixtures for switches. This tool no longer writes HAR files.',
    )
    process.exitCode = 1
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main()
