import { defineClientPlugin, MenuItem } from '@dshfiles/dshx/client'
import { createTestClient } from '@dshfiles/dshx/testing'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NewThreadSource } from './new-thread-source.js'
import { NewViewChooser } from './new-view-chooser.js'
import type { WorkbenchPanelDefinition } from './registry.js'

afterEach(cleanup)

const source = (id: string, title: string, extra: Partial<WorkbenchPanelDefinition> = {}): WorkbenchPanelDefinition => ({
  id,
  title,
  component: () => null,
  ...extra,
})

describe('NewViewChooser', () => {
  it('names each view without its plugin, searches the full names, and keeps special-view ordering', () => {
    const definitions = [
      source('backlog', 'Backlog: Items'),
      source('dshfiles-settings', 'Settings Shell: Settings'),
      source('plugins', 'Plugin Manager: Plugins'),
      source('current-conversation', 'Rich Composer: Current conversation', { allowMultiple: true }),
    ]
    render(<NewViewChooser definitions={definitions} onSelect={() => undefined} />)
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Settings', 'Items', 'Plugins'])
    fireEvent.change(screen.getByRole('textbox', { name: 'Search views' }), { target: { value: 'settings shell' } })
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Settings'])
    fireEvent.change(screen.getByRole('textbox', { name: 'Search views' }), { target: { value: 'Rich Composer' } })
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText('No matching views.')).toBeDefined()
  })

  it('keeps the qualified name when two views would share a short name', () => {
    const definitions = [source('backlog', 'Backlog: Items'), source('queue', 'Queue: Items'), source('jj', 'Jujutsu')]
    render(<NewViewChooser definitions={definitions} onSelect={() => undefined} />)
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Backlog: Items', 'Jujutsu', 'Queue: Items'])
  })

  it('shows and searches the qualified discovery name without changing the tab title', () => {
    const definitions = [source('agents', 'Directory', { discoveryTitle: 'Agents › Directory' })]
    render(<NewViewChooser definitions={definitions} onSelect={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Agents › Directory' })).toBeDefined()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search views' }), { target: { value: 'agents' } })
    expect(screen.getByRole('button', { name: 'Agents › Directory' })).toBeDefined()
    expect(definitions[0]?.title).toBe('Directory')
  })

  it('lists workspace views without separate current-conversation sources', () => {
    const definitions = [
      source('backlog', 'Backlog'),
      source('settings', 'Settings'),
      source('settings/accounts', 'AI Accounts', { hiddenFromAdd: true }),
      source('current-conversation', 'Current conversation', { allowMultiple: true }),
      source('runtime', 'Thread A', { tabId: 'thread:a' }),
    ]
    const select = vi.fn()
    render(<NewViewChooser definitions={definitions} onSelect={select} />)
    expect(screen.getByRole('region', { name: 'Choose a view' })).toBeDefined()
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Backlog', 'Settings'])
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Settings' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Backlog' }))
    expect(select).toHaveBeenCalledWith(definitions[0])
  })

  it('searches view names, supports no matches, and focuses only the active chooser', () => {
    const definitions = [source('current-conversation', 'Current conversation'), source('jj', 'Jujutsu')]
    const view = render(<NewViewChooser definitions={definitions} onSelect={() => undefined} autoFocus={false} />)
    const input = screen.getByRole('textbox', { name: 'Search views' })
    expect(document.activeElement).not.toBe(input)
    view.rerender(<NewViewChooser definitions={definitions} onSelect={() => undefined} autoFocus />)
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: ' Juj ' } })
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Jujutsu'])
    fireEvent.change(input, { target: { value: 'unavailable view' } })
    expect(screen.getByText('No matching views.')).toBeDefined()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('offers New thread first and finds it by searching new or thread', () => {
    const newThread = NewThreadSource.create(() => undefined).definition
    const definitions = [source('backlog', 'Backlog: Items'), source('dshfiles-settings', 'Settings Shell: Settings'), newThread]
    const select = vi.fn()
    render(<NewViewChooser definitions={definitions} onSelect={select} />)
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['New thread', 'Settings', 'Items'])
    const input = screen.getByRole('textbox', { name: 'Search views' })
    for (const query of ['new', 'Thread']) {
      fireEvent.change(input, { target: { value: query } })
      expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['New thread'])
    }
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }))
    expect(select).toHaveBeenCalledWith(newThread)
  })

  it('shows one muted line instead of unusable thread panels while no thread is open, and leads with the views', () => {
    let thread: string | undefined
    const listeners = new Set<() => void>()
    const onScreen = {
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      getSnapshot: () => thread,
    }
    const facet = (kind: string, order: number, title: string) =>
      source(`facet/${kind}`, title, { threadFacet: { kind, order, title: () => title, description: () => `This thread's ${kind}.`, onScreen } })
    const definitions = [facet('changes', 20, 'Changes'), facet('cost', 61, 'Cost'), source('backlog', 'Backlog'), source('dshfiles-settings', 'Settings')]
    render(<NewViewChooser definitions={definitions} onSelect={() => undefined} />)

    expect(screen.queryByRole('group', { name: 'This thread' })).toBeNull()
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Settings', 'Backlog'])
    expect(screen.getAllByRole('button').every(button => !button.hasAttribute('disabled'))).toBe(true)
    expect(screen.getByText('Open a thread to choose its views here.')).toBeDefined()

    act(() => {
      thread = 'thread-a'
      for (const listener of listeners) listener()
    })
    expect(screen.queryByText('Open a thread to choose its views here.')).toBeNull()
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
      "ChangesThis thread's changes.",
      "CostThis thread's cost.",
      'Settings',
      'Backlog',
    ])
  })

  it('fills its pane instead of sitting in a centred column', () => {
    render(<NewViewChooser definitions={[source('backlog', 'Backlog')]} onSelect={() => undefined} />)
    const column = screen.getByRole('region', { name: 'Choose a view' }).firstElementChild
    expect(column?.className).not.toMatch(/mx-auto|max-w-xl/u)
  })

  it('lists contributed workbench.new-view rows as actions that run and close the chooser', async () => {
    const client = await createTestClient()
    const run = vi.fn()
    const close = vi.fn()
    try {
      await act(async () => {
        await client.mount(
          defineClientPlugin({
            id: 'actions',
            uses: ['ui'],
            setup: api => {
              api.add(MenuItem, { id: 'web', menu: 'workbench.new-view', title: 'Open web page', keywords: ['browser'], run })
              api.add(MenuItem, { id: 'other', menu: 'elsewhere', title: 'Not here', run })
            },
          }),
          { packageId: '@test/actions' },
        )
      })
      render(<NewViewChooser definitions={[source('backlog', 'Backlog')]} onSelect={() => undefined} onRun={close} />)
      expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Backlog', 'Open web page'])
      fireEvent.change(screen.getByRole('textbox', { name: 'Search views' }), { target: { value: 'browser' } })
      fireEvent.click(screen.getByRole('button', { name: 'Open web page' }))
      expect(run).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledOnce()
    } finally {
      await client.dispose()
    }
  })

  it('drops a contributed action that only repeats a listed view, and keeps one that does more (round ten 022)', async () => {
    const client = await createTestClient()
    try {
      await act(async () => {
        await client.mount(
          defineClientPlugin({
            id: 'actions',
            uses: ['ui'],
            setup: api => {
              api.add(MenuItem, { id: 'processes', menu: 'workbench.new-view', title: 'Observe › Processes', run: () => undefined })
              api.add(MenuItem, { id: 'ram', menu: 'workbench.new-view', title: 'Observe › Processes › RAM', run: () => undefined })
            },
          }),
          { packageId: '@test/actions' },
        )
      })
      render(<NewViewChooser definitions={[source('processes', 'Observe › Processes')]} onSelect={() => undefined} />)
      expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Observe › Processes', 'Observe › Processes › RAM'])
    } finally {
      await client.dispose()
    }
  })
})
