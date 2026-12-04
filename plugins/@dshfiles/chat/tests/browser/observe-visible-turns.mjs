#!/usr/bin/env node
/**
 * Browser regression for the turn-rail viewport observer
 * observeVisibleTurns({ column, scroller, onChange }) => cleanup
 *
 * Asserts the reported first/last Turn follows the transcript (tail, paging back,
 * prepended/appended/removed rows) and that scrolls it does not care about, or
 * that arrive after cleanup, cost zero layout reads.
 *
 *   node plugins/@dshfiles/chat/tests/browser/observe-visible-turns.mjs [--module <ts file>]
 */

import { readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(here, '../../../../..')

const loadPlaywright = async () => {
  const store = resolve(repositoryRoot, 'node_modules/.pnpm')
  const directory = readdirSync(store)
    .filter(entry => entry.startsWith('playwright@'))
    .sort()
    .at(-1)
  const loaded = await import(resolve(store, directory, 'node_modules/playwright/index.js'))
  return loaded.default ?? loaded
}

const FIXTURE =
  '<style>body{margin:0}[data-chat-turn]{height:100px;box-sizing:border-box}</style><div id="sidebar" style="height:120px;overflow-y:auto"><div style="height:900px"></div></div><div id="scroller" style="height:500px;overflow-y:auto"><div id="column"></div></div>'

const settle = async page => {
  const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  await page.evaluate(frame)
  await page.waitForTimeout(150)
  await page.evaluate(frame)
}

const bootstrap = (page, moduleSource) =>
  page.evaluate(async source => {
    window.rect = 0
    const original = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      window.rect += 1
      return original.call(this)
    }
    window.rangeCount = 0
    window.scroller = document.getElementById('scroller')
    window.column = document.getElementById('column')
    window.makeRow = turn => {
      const row = document.createElement('div')
      row.dataset.chatTurn = String(turn)
      return row
    }
    for (let turn = 0; turn < 40; turn += 1) window.column.append(window.makeRow(turn))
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

const main = async () => {
  const index = process.argv.indexOf('--module')
  const modulePath = index === -1 ? resolve(here, '../../src/observe-visible-turns.ts') : resolve(process.argv[index + 1])
  const { chromium } = await loadPlaywright()
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(String(error)))

  const failures = []
  try {
    await page.setContent(FIXTURE)
    await bootstrap(page, stripTypeScriptTypes(await readFile(modulePath, 'utf8'), { mode: 'transform' }))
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
