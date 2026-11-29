import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'vitest'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
import { sidebarChildren } from './sidebar-contract.js'

const childSlotOwner = () => (_props: { readonly renderSlot: unknown }) => null

test('composition disables native declarations before the full sidebar can own them', async () => {
  const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /- id: ui-sidebar\s+disabled: true/)

  const slots = new SlotCore()
  slots.register(
    {
      name: 'root',
      children: { sidebar: { kind: 'single', scope: 'root' } },
    },
    childSlotOwner(),
  )

  const nativeComponent = childSlotOwner()
  const nativeDispose = slots.register(
    {
      name: 'sidebar',
      registrant: 'ui-sidebar',
      children: sidebarChildren,
    },
    nativeComponent,
  )

  assert.throws(
    () =>
      slots.register(
        {
          name: 'sidebar',
          priority: -1000,
          registrant: '@dshfiles/thread-sidebar',
          children: sidebarChildren,
        },
        childSlotOwner(),
      ),
    /already declared/,
  )

  nativeDispose()
  const sidebarComponent = childSlotOwner()
  slots.register(
    {
      name: 'sidebar',
      priority: -1000,
      registrant: '@dshfiles/thread-sidebar',
      children: sidebarChildren,
    },
    sidebarComponent,
  )

  const sidebarWinner = slots.entriesOfSlot('sidebar')[0]
  assert.equal(sidebarWinner?.component, sidebarComponent)
  assert.equal(sidebarWinner?.options.priority, -1000)

  const nativeWorkspaceBrowser = () => null
  const customThreadBrowser = () => null
  slots.register({ name: 'sidebar.workspaces', registrant: 'ui-workspace' }, nativeWorkspaceBrowser)
  slots.register({ name: 'sidebar.workspaces', priority: -1000, registrant: '@dshfiles/thread-sidebar' }, customThreadBrowser)

  const workspacesWinner = slots.entriesOfSlot('sidebar.workspaces')[0]
  assert.equal(workspacesWinner?.component, customThreadBrowser)
  assert.equal(workspacesWinner?.options.priority, -1000)
})

test('fixed sidebar chrome keeps its native toolbar but leaves previews to the regular Workbench view', async () => {
  const source = await readFile(new URL('./sidebar-shell.tsx', import.meta.url), 'utf8')
  assert.match(source, /renderSlot\('sidebar\.brand\.mark'/)
  assert.match(source, /renderSlot\('sidebar\.brand\.name'/)
  assert.match(source, /renderSlot\('sidebar\.settings'/)
  assert.match(source, /renderSlot\('sidebar\.footer\.action'/)
  assert.equal(/renderSlot\(\s*['"]sidebar\.footer\.above['"]/.test(source), false)
})

test('the conversation header leaves activity in the tabs and owns one combined action menu', async () => {
  const source = await readFile(new URL('./client-entry.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /thread-sidebar-live-activity|HeaderLiveActivity/)
  assert.match(source, /ctx\.slots\.inject\('conversation\.session\.header\.menu'/)
  // The header's own native actions (exports, Open in…) join that menu through rich-composer's published header menu.
  const menu = await readFile(new URL('./header-actions.tsx', import.meta.url), 'utf8')
  assert.match(menu, /ThreadViewsModel\.headerMenu\(sessionId\)/)
})

test('the seat above the foot exists only once this sidebar declares it', () => {
  const slots = new SlotCore()
  slots.register({ name: 'root', children: { sidebar: { kind: 'single', scope: 'root' } } }, childSlotOwner())
  const strip = () => null
  assert.throws(() => slots.register({ name: 'sidebar.footer.above', id: 'usage-strip' }, strip))

  slots.register({ name: 'sidebar', priority: -1000, registrant: '@dshfiles/thread-sidebar', children: sidebarChildren }, childSlotOwner())
  slots.register({ name: 'sidebar.footer.above', id: 'usage-strip' }, strip)
  assert.equal(slots.spec('sidebar.footer.above')?.kind, 'list')
  assert.equal(slots.entriesOfSlot('sidebar.footer.above')[0]?.component, strip)
})
