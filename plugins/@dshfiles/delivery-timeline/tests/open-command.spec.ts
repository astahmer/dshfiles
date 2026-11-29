import { Command, defineClientPlugin, type CommandItem, type Subscribable } from '@dshfiles/dshx/client'
import { createTestClient } from '@dshfiles/dshx/testing'
import { expect, it, vi } from 'vitest'
import { registerTimelineCommand } from '../src/open-command.js'

it('registers an explicit palette command, opens the view and removes it on disposal', async () => {
  const client = await createTestClient()
  const open = vi.fn()
  let commands: Subscribable<readonly CommandItem[]> | undefined
  try {
    const mounted = await client.mount(
      defineClientPlugin({
        id: 'timeline-command',
        uses: ['ui'],
        setup(plugin) {
          commands = plugin.list(Command)
          registerTimelineCommand(plugin, open)
        },
      }),
      { packageId: '@dshfiles/delivery-timeline' },
    )
    const command = commands?.get().find(item => item.id === '@dshfiles/delivery-timeline.open')
    expect(command?.title).toBe('Open Delivery timeline')
    await command?.run?.()
    expect(open).toHaveBeenCalledTimes(1)
    await mounted.dispose()
    expect(commands?.get()).toEqual([])
  } finally {
    await client.dispose()
  }
})
