// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DialogHost } from './dialog-host.js'
import { createDialogQueue, type DialogQueue } from './dialog-queue.js'

let queue: DialogQueue

beforeEach(() => {
  // jsdom has no layout; cmdk scrolls the active row into view and Radix measures with ResizeObserver.
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  )
  queue = createDialogQueue()
  render(<DialogHost current={queue.current} />)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const ask = <T,>(open: () => Promise<T>): Promise<T> => {
  let pending: Promise<T> | undefined
  act(() => {
    pending = open()
  })
  if (pending === undefined) throw new Error('the request never started')
  return pending
}

const pressEscape = (): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
}

describe('confirm', () => {
  it('gives every dialog the 12 px dialog radius', async () => {
    const confirm = ask(() => queue.service.confirm({ title: 'Delete Old draft?' }))
    expect(screen.getByRole('alertdialog').className).toContain('dshx:rounded-xl')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await confirm
    const prompt = ask(() => queue.service.prompt({ title: 'Rename' }))
    expect(screen.getByRole('dialog').className).toContain('dshx:rounded-xl')
    pressEscape()
    await prompt
    const select = ask(() => queue.service.select({ title: 'Pick a model', options: [{ value: 'a', title: 'A' }] }))
    expect(screen.getByRole('dialog').className).toContain('dshx:rounded-xl')
    pressEscape()
    await select
  })

  it('resolves true from the confirm button', async () => {
    const answer = ask(() => queue.service.confirm({ title: 'Delete it?', confirm: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await expect(answer).resolves.toBe(true)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('resolves false from cancel', async () => {
    const answer = ask(() => queue.service.confirm({ title: 'Delete it?' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await expect(answer).resolves.toBe(false)
  })

  it('resolves false on Escape', async () => {
    const answer = ask(() => queue.service.confirm({ title: 'Delete it?' }))
    await screen.findByRole('alertdialog')
    pressEscape()
    await expect(answer).resolves.toBe(false)
  })

  it('resolves false on a press outside the dialog', async () => {
    const answer = ask(() => queue.service.confirm({ title: 'Delete it?' }))
    await screen.findByRole('alertdialog')
    fireEvent.pointerDown(document.body)
    await expect(answer).resolves.toBe(false)
  })

  it('styles danger as destructive and starts focus on cancel', async () => {
    void ask(() => queue.service.confirm({ title: 'Wipe?', confirm: 'Wipe', danger: true }))
    const confirm = await screen.findByRole('button', { name: 'Wipe' })
    expect(confirm.className).toContain('dshx:bg-destructive')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })))
  })

  it('starts focus on confirm when not dangerous', async () => {
    void ask(() => queue.service.confirm({ title: 'Continue?', confirm: 'Continue' }))
    const confirm = await screen.findByRole('button', { name: 'Continue' })
    await waitFor(() => expect(document.activeElement).toBe(confirm))
  })
})

describe('decide', () => {
  const input = { title: 'Compact first?', confirm: 'Compact and switch', alternative: 'Switch only' }

  it('resolves each way out and starts focus on the confirm action', async () => {
    const first = ask(() => queue.service.decide(input))
    const confirm = await screen.findByRole('button', { name: 'Compact and switch' })
    await waitFor(() => expect(document.activeElement).toBe(confirm))
    fireEvent.click(confirm)
    await expect(first).resolves.toBe('confirm')
    const second = ask(() => queue.service.decide(input))
    fireEvent.click(await screen.findByRole('button', { name: 'Switch only' }))
    await expect(second).resolves.toBe('alternative')
    const third = ask(() => queue.service.decide(input))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await expect(third).resolves.toBeUndefined()
  })

  it('sizes all three buttons by the kit control height: 32px under a mouse, 44px on a coarse pointer (round ten)', async () => {
    void ask(() => queue.service.decide(input))
    const buttons = await Promise.all(['Cancel', 'Switch only', 'Compact and switch'].map(name => screen.findByRole('button', { name })))
    for (const button of buttons) {
      const own = button.className.split(/\s+/u)
      expect(own).toContain('dshx:h-(--dshx-control-h)')
      // A fixed small height (sm h-7, xs h-6) would stay under 44px on a phone.
      expect(own.filter(name => /^dshx:h-\d/u.test(name))).toEqual([])
    }
  })

  it('resolves undefined on Escape and on a press outside, never the alternative', async () => {
    const escaped = ask(() => queue.service.decide(input))
    await screen.findByRole('alertdialog')
    pressEscape()
    await expect(escaped).resolves.toBeUndefined()
    const outside = ask(() => queue.service.decide(input))
    await screen.findByRole('alertdialog')
    fireEvent.pointerDown(document.body)
    await expect(outside).resolves.toBeUndefined()
  })
})

describe('alert', () => {
  it('shows one button and resolves when it is pressed', async () => {
    const answer = ask(() => queue.service.alert({ title: 'Saved', description: 'All done.' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.querySelectorAll('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await expect(answer).resolves.toBeUndefined()
  })
})

describe('prompt', () => {
  it('ignores an empty submit and resolves the typed value', async () => {
    const answer = ask(() => queue.service.prompt({ title: 'Name' }))
    const field = await screen.findByRole('textbox', { name: 'Name' })
    fireEvent.submit(field.closest('form') ?? field)
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.change(field, { target: { value: '   ' } })
    fireEvent.submit(field.closest('form') ?? field)
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.change(field, { target: { value: 'main' } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await expect(answer).resolves.toBe('main')
  })

  it('selects the initial value and hides a secret', async () => {
    void ask(() => queue.service.prompt({ title: 'Token', initial: 'abc', secret: true }))
    await screen.findByRole('dialog')
    const field = document.querySelector('input')
    expect(field?.type).toBe('password')
    await waitFor(() => expect(document.activeElement).toBe(field))
    expect([field?.selectionStart, field?.selectionEnd]).toEqual([0, 3])
  })

  it('resolves undefined on Escape', async () => {
    const answer = ask(() => queue.service.prompt({ title: 'Name', initial: 'x' }))
    await screen.findByRole('dialog')
    pressEscape()
    await expect(answer).resolves.toBeUndefined()
  })
})

describe('select', () => {
  const options = [
    { title: 'Alpha', value: 'alpha', group: 'Letters' },
    { title: 'Beta', description: 'second letter', value: 'beta', group: 'Letters' },
    { title: 'One', value: 'one', group: 'Numbers' },
  ] as const

  it('groups options, marks the current one and resolves the picked value', async () => {
    const answer = ask(() => queue.service.select({ title: 'Pick', options, current: 'beta' }))
    await screen.findByRole('dialog')
    expect(screen.getByText('Letters')).toBeTruthy()
    expect(screen.getByText('Numbers')).toBeTruthy()
    expect(screen.getByRole('option', { name: /Beta/ }).getAttribute('aria-current')).toBe('true')
    fireEvent.click(screen.getByRole('option', { name: /One/ }))
    await expect(answer).resolves.toBe('one')
  })

  it('searches over title and description', async () => {
    void ask(() => queue.service.select({ title: 'Pick', options }))
    const search = await screen.findByRole('combobox')
    fireEvent.change(search, { target: { value: 'second' } })
    await waitFor(() => expect(screen.queryAllByRole('option').map(option => option.textContent)).toEqual(['Betasecond letter']))
  })

  it('resolves undefined on Escape', async () => {
    const answer = ask(() => queue.service.select({ title: 'Pick', options }))
    await screen.findByRole('dialog')
    pressEscape()
    await expect(answer).resolves.toBeUndefined()
  })
})

describe('queue', () => {
  it('opens one request at a time, in arrival order', async () => {
    const first = ask(() => queue.service.confirm({ title: 'First?' }))
    const second = ask(() => queue.service.prompt({ title: 'Second' }))
    await screen.findByText('First?')
    expect(screen.queryByText('Second')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await expect(first).resolves.toBe(true)
    const field = await screen.findByRole('textbox', { name: 'Second' })
    fireEvent.change(field, { target: { value: 'ok' } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await expect(second).resolves.toBe('ok')
  })

  it('cancels every open and waiting request when disposed', async () => {
    const first = ask(() => queue.service.confirm({ title: 'First?' }))
    const second = ask(() => queue.service.select({ title: 'Pick', options: [{ title: 'A', value: 'a' }] }))
    act(() => queue.dispose())
    await expect(first).resolves.toBe(false)
    await expect(second).resolves.toBeUndefined()
  })
})
