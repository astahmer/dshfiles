#!/usr/bin/env node
/**
 * Browser regression for the turn-rail viewport observer
 * observeVisibleTurns({ column, scroller, onChange }) => cleanup
 *
 * Asserts the reported first/last Turn follows the transcript (tail, paging back,
 * prepended/appended/removed rows, rows that grow, shrink, start at zero height or
 * change their Turn) and that scrolls it does not care about, or that arrive after
 * cleanup, cost zero layout reads.
 *
 * --bench also scrolls 2000 rows for 120 frames under the previous per-frame
 * getBoundingClientRect scan and under the observer, and prints the renderer's
 * script/layout/style time from the DevTools Performance domain.
 *
 *   pnpm --dir plugins/@dshfiles/chat test:browser [--module <ts file>] [--bench]
 *
 * Needs the Playwright headless shell: pnpm --dir plugins/@dshfiles/chat exec playwright-core install chromium-headless-shell
 */

import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const here = dirname(fileURLToPath(import.meta.url))

const FIXTURE =
  '<style>body{margin:0}[data-chat-turn]{height:100px;box-sizing:border-box}</style><div id="sidebar" style="height:120px;overflow-y:auto"><div style="height:900px"></div></div><div id="scroller" style="height:500px;overflow-y:auto"><div id="column"></div></div>'

const settle = async page => {
  const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  await page.evaluate(frame)
  await page.waitForTimeout(150)
  await page.evaluate(frame)
}

const fillColumn = (page, rowCount) =>
  page.evaluate(count => {
    window.rangeCount = 0
    window.scroller = document.getElementById('scroller')
    window.column = document.getElementById('column')
    window.makeRow = turn => {
      const row = document.createElement('div')
      row.dataset.chatTurn = String(turn)
      return row
    }
    for (let turn = 0; turn < count; turn += 1) window.column.append(window.makeRow(turn))
  }, rowCount)

const countLayoutReads = page =>
  page.evaluate(() => {
    window.rect = 0
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      window.rect += 1
      return original.call(this)
    }
  })

const installObserver = (page, moduleSource) =>
  page.evaluate(async source => {
    const module = await import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })))
    window.cleanupVisible = module.observeVisibleTurns({
      column: window.column,
      scroller: window.scroller,
      onChange: range => {
        window.range = range
        window.rangeCount += 1
      },
    })
  }, moduleSource)

const steps = page => [
  ['initial range', state => state.range?.first === 0 && state.range?.last === 4],
  [
    'unrelated sidebar scroll is free',
    state => state.rect === 0 && state.rangeCount === 0,
    () =>
      page.evaluate(() => {
        const sidebar = document.getElementById('sidebar')
        for (let step = 0; step < 20; step += 1) sidebar.scrollTop += 20
      }),
  ],
  [
    'tail range, no geometry read',
    state => state.range?.last === 39 && state.rect === 0,
    () =>
      page.evaluate(() => {
        window.scroller.scrollTop = window.scroller.scrollHeight
      }),
  ],
  [
    'paging back one page, no geometry read',
    state => state.range?.first === 31 && state.range?.last === 35 && state.rect === 0,
    () =>
      page.evaluate(() => {
        window.scroller.scrollTop -= 400
      }),
  ],
  [
    'prepended history joins the range',
    state => state.range?.first === -10,
    () =>
      page.evaluate(() => {
        const fragment = document.createDocumentFragment()
        for (let turn = -10; turn < 0; turn += 1) fragment.append(window.makeRow(turn))
        window.column.prepend(fragment)
        window.scroller.scrollTop = 0
      }),
  ],
  [
    'appended tail joins the range',
    state => state.range?.last === 42,
    () =>
      page.evaluate(() => {
        for (let turn = 40; turn < 43; turn += 1) window.column.append(window.makeRow(turn))
        window.scroller.scrollTop = window.scroller.scrollHeight
      }),
  ],
  [
    'removed rows leave the range',
    state => state.range?.first === -8,
    () =>
      page.evaluate(() => {
        for (const row of [...window.column.children].slice(0, 2)) row.remove()
        window.scroller.scrollTop = 0
      }),
  ],
  [
    'growing row pushes neighbours out of view',
    state => state.range?.first === -8 && state.range?.last === -7,
    () =>
      page.evaluate(() => {
        window.column.firstElementChild.style.height = '450px'
      }),
  ],
  [
    'shrinking row pulls neighbours back into view',
    state => state.range?.first === -8 && state.range?.last === -4,
    () =>
      page.evaluate(() => {
        window.column.firstElementChild.style.height = ''
      }),
  ],
  [
    'zero-height row stays out of the range',
    state => state.range?.first === -8 && state.range?.last === -4,
    () =>
      page.evaluate(() => {
        window.lateRow = window.makeRow(50)
        window.lateRow.style.height = '0px'
        window.column.prepend(window.lateRow)
      }),
  ],
  [
    'zero-height row joins the range once it expands',
    state => state.range?.first === -8 && state.range?.last === 50,
    () =>
      page.evaluate(() => {
        window.lateRow.style.height = ''
      }),
  ],
  [
    'renamed row reports its new Turn',
    state => state.range?.first === -8 && state.range?.last === 60,
    () =>
      page.evaluate(() => {
        window.lateRow.dataset.chatTurn = '60'
      }),
  ],
  [
    'nothing runs after cleanup',
    state => state.rect === 0 && state.rangeCount === 0,
    () =>
      page.evaluate(() => {
        window.cleanupVisible()
        window.scroller.scrollTop = 800
        window.scroller.style.height = '900px'
      }),
  ],
]

const installPerFrameScan = page =>
  page.evaluate(() => {
    let frame = 0
    const measure = () => {
      frame = 0
      const bounds = window.scroller.getBoundingClientRect()
      let first = Number.POSITIVE_INFINITY
      let last = Number.NEGATIVE_INFINITY
      for (const row of window.column.querySelectorAll(':scope > [data-chat-turn]')) {
        const rect = row.getBoundingClientRect()
        if (rect.height === 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue
        const turn = Number(row.dataset.chatTurn)
        if (!Number.isFinite(turn)) continue
        first = Math.min(first, turn)
        last = Math.max(last, turn)
      }
      window.range = Number.isFinite(first) ? { first, last } : null
    }
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure)
    }
    schedule()
    document.addEventListener('scroll', schedule, { capture: true, passive: true })
    new ResizeObserver(schedule).observe(window.column)
  })

const BENCH_ROWS = 2000
const BENCH_FRAMES = 120

const benchmark = async (browser, name, install) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  try {
    await page.setContent(FIXTURE)
    await fillColumn(page, BENCH_ROWS)
    await install(page)
    await settle(page)
    const session = await page.context().newCDPSession(page)
    await session.send('Performance.enable')
    const read = async () => Object.fromEntries((await session.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]))
    const before = await read()
    await page.evaluate(async frames => {
      for (let frame = 0; frame < frames; frame += 1) {
        window.scroller.scrollTop += 37
        await new Promise(done => requestAnimationFrame(done))
      }
    }, BENCH_FRAMES)
    await settle(page)
    const after = await read()
    const perFrame = key => (((after[key] - before[key]) * 1000) / BENCH_FRAMES).toFixed(3)
    console.log(
      `bench ${name}: ${BENCH_ROWS} rows, ${BENCH_FRAMES} frames, per frame script ${perFrame('ScriptDuration')}ms layout ${perFrame('LayoutDuration')}ms style ${perFrame('RecalcStyleDuration')}ms task ${perFrame('TaskDuration')}ms, last range ${JSON.stringify(await page.evaluate(() => window.range))}`,
    )
  } finally {
    await page.close()
  }
}

const main = async () => {
  const index = process.argv.indexOf('--module')
  const modulePath = index === -1 ? resolve(here, '../../src/observe-visible-turns.ts') : resolve(process.argv[index + 1])
  const moduleSource = stripTypeScriptTypes(await readFile(modulePath, 'utf8'), { mode: 'transform' })
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))

  const failures = []
  try {
    await page.setContent(FIXTURE)
    await fillColumn(page, 40)
    await countLayoutReads(page)
    await installObserver(page, moduleSource)
    await settle(page)
    for (const [name, expect, act] of steps(page)) {
      await page.evaluate(() => {
        window.rect = 0
        window.rangeCount = 0
      })
      if (act) await act()
      await settle(page)
      const state = await page.evaluate(() => ({ range: window.range, rangeCount: window.rangeCount, rect: window.rect }))
      const passed = expect(state)
      console.log((passed ? 'ok   ' : 'FAIL ') + name + ' — ' + JSON.stringify(state))
      if (!passed) failures.push(name)
    }
    const clean = pageErrors.length === 0
    console.log((clean ? 'ok   ' : 'FAIL ') + 'no page errors — ' + JSON.stringify(pageErrors))
    if (!clean) failures.push('no page errors')
    if (process.argv.includes('--bench')) {
      await benchmark(browser, 'per-frame scan', installPerFrameScan)
      await benchmark(browser, 'observer', benchPage => installObserver(benchPage, moduleSource))
    }
  } finally {
    await browser.close()
  }
  console.log(failures.length === 0 ? 'all checks passed' : String(failures.length) + ' failed')
  process.exitCode = failures.length === 0 ? 0 : 1
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
