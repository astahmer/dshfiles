// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { GroupKey, NodeKey } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatNodeStore } from './native/contract/snapshot.ts'
import {
  RunFoldContext,
  RunFoldStore,
  RunFoldSummary,
  useRunFoldAbsorbed,
  useRunFoldHidden,
  useRunFoldPlacements,
  type RunFoldScope,
} from './native/chat/RunFold.tsx'
import { trailingGroupKeys } from './trailing-group-keys.ts'
import { RunFoldKinds } from './run-fold-kinds.ts'
import type { RunFoldKind, RunFoldStatus } from './run-folds.ts'

/**
 * Round 21 D6: a subagent call that failed to start is kept outside "Worked for", right after the group whose run folds
 * the other calls. The run's summary counted only the rows inside the group ("6 subagents") while 7 rows showed.
 */

const status = new Map<string, RunFoldStatus>()
const agentKind: RunFoldKind = {
  id: 'agent',
  Icon: () => null,
  claims: call => call.toolName === 'subagent',
  useStates: ({ calls }) => calls.map(call => ({ status: status.get(call.callId) ?? 'working' })),
  useText: () => ({ count: count => `${String(count)} ${count === 1 ? 'subagent' : 'subagents'}`, active: 'working', done: 'finished' }),
}

// SAFETY: the fold reads only `kind` and the root call's name, phase, error flag and content of a tool-call node.
const toolNode = (key: string, isError: boolean) =>
  ({
    kind: 'tool-call',
    data: { root: { kind: 'result', callId: key, name: 'subagent', call: { name: 'subagent', argsRaw: '{}' }, isError, content: [] } },
  }) as never

const store = (keys: readonly string[], failed: ReadonlySet<string>): ChatNodeStore => {
  const nodes = new Map(keys.map(key => [key, toolNode(key, failed.has(key))]))
  // SAFETY: the fold reads nodes and subscribes to them; nothing else of the store.
  return {
    get: (key: string) => nodes.get(key),
    source: () => ({ getSnapshot: () => undefined, subscribe: () => () => undefined }),
  } as unknown as ChatNodeStore
}

// SAFETY: the summary only translates its own keys; the identity translator covers them.
const t = ((key: string) => (key === 'message.runFold.failed' ? 'failed' : key === 'message.runFold.stopped' ? 'stopped' : key)) as never

const scope: RunFoldScope = {
  // SAFETY: a fixture session id; nothing validates it.
  sessionId: 'session-1' as SessionId,
  enabled: true,
  runtime: { useSessions: (() => undefined) as never, useSessionStatus: (() => undefined) as never },
}

/** The group's rows with their fold, then the row the Turn keeps outside the group, as the flow lays them out. */
const Group = (props: { readonly nodeStore: ChatNodeStore; readonly inside: readonly string[]; readonly trailing: readonly string[] }) => {
  const placements = useRunFoldPlacements(props.nodeStore, props.inside, props.trailing)
  return (
    <>
      {props.inside.map((key, index) => (
        <Seat key={key} nodeKey={key} placement={placements[index]} nodeStore={props.nodeStore} />
      ))}
    </>
  )
}

const Seat = (props: { readonly nodeKey: string; readonly placement: ReturnType<typeof useRunFoldPlacements>[number]; readonly nodeStore: ChatNodeStore }) => {
  const hidden = useRunFoldHidden(props.placement, props.nodeKey)
  return (
    <>
      {props.placement?.head === undefined ? null : (
        <RunFoldSummary runKey={props.placement.runKey} memberKeys={props.placement.head.memberKeys} nodeStore={props.nodeStore} t={t} />
      )}
      {hidden ? null : <div data-testid="row">{props.nodeKey}</div>}
    </>
  )
}

/** The flow: the group, then its kept-outside rows, folded by the flow only when the group did not take them. */
const Flow = (props: { readonly nodeStore: ChatNodeStore; readonly inside: readonly string[]; readonly trailing: readonly string[] }) => {
  const absorbed = useRunFoldAbsorbed()
  const flowKeys = props.trailing.map(key => (absorbed.has(key) ? undefined : key))
  const placements = useRunFoldPlacements(props.nodeStore, flowKeys)
  return (
    <RunFoldContext.Provider value={scope}>
      <Group nodeStore={props.nodeStore} inside={props.inside} trailing={props.trailing} />
      {props.trailing.map((key, index) => (
        <Seat key={key} nodeKey={key} placement={placements[index]} nodeStore={props.nodeStore} />
      ))}
    </RunFoldContext.Provider>
  )
}

const summary = (): string =>
  screen
    .getAllByRole('button')
    .map(button => button.getAttribute('aria-label') ?? '')
    .join(' | ')
const rows = (): readonly string[] => screen.queryAllByTestId('row').map(row => row.textContent ?? '')

let unfollow: () => void = () => undefined
const kinds = (): void => {
  unfollow = RunFoldKinds.follow({ get: () => [agentKind], subscribe: () => () => undefined })
}

afterEach(() => {
  cleanup()
  unfollow()
  status.clear()
})

describe('trailing group keys', () => {
  const group = (key: string) => ({ kind: 'group', key: brandString<GroupKey>(key) }) as const
  it('only assigns adjacent ungrouped tool calls, preserving unchanged arrays across rebuilds', () => {
    const node = (key: string) => ({ kind: 'node', key: brandString<NodeKey>(key) }) as const
    const entries = [
      group('empty'),
      group('run'),
      node('a'),
      node('b'),
      node('missing'),
      node('later'),
      group('split'),
      { ...node('part'), groupPart: 'response' },
      node('later'),
      group('last'),
    ] as const
    const nodeStore = store(['a', 'b', 'later', 'part'], new Set(['a', 'b']))
    const first = trailingGroupKeys({ entries, nodeStore, previous: new Map() })
    expect([...first]).toEqual([['run', ['a', 'b']]])
    expect(trailingGroupKeys({ entries: [...entries], nodeStore, previous: first }).get('run')).toBe(first.get('run'))
    expect(trailingGroupKeys({ entries: entries.filter(entry => entry.key !== 'a'), nodeStore, previous: first }).get('run')).toEqual(['b'])
  })

  it('reads a linear number of rows as the transcript grows', () => {
    const reads = (length: number) => {
      let count = 0
      const entries = Array.from({ length }, (_, index) => group(String(index)))
      entries.forEach((entry, index) =>
        Object.defineProperty(entries, index, {
          get: () => {
            count++
            return entry
          },
        }),
      )
      expect(trailingGroupKeys({ entries, nodeStore: store([], new Set()), previous: new Map() }).size).toBe(0)
      return count
    }
    expect(reads(512)).toBeLessThanOrEqual(2 * reads(256) + 4)
  })
})

describe('a run beside a failed call kept outside "Worked for" (round 21 D6)', () => {
  const inside = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']

  it('counts the failed call in the run it sits beside, with the run collapsed and open', () => {
    kinds()
    for (const [key, value] of [
      ['c2', 'stopped'],
      ['c5', 'stopped'],
      ['c6', 'done'],
      ['c7', 'failed'],
    ] as const)
      status.set(key, value)
    render(<Flow nodeStore={store([...inside, 'c7'], new Set(['c7']))} inside={inside} trailing={['c7']} />)
    expect(summary()).toBe('7 subagents · 3 working · 1 failed · 2 stopped · 1 finished')
    // Collapsed: the summary and the failed call, which stays visible beside it.
    expect(rows()).toEqual(['c7'])
    const runKey = `session-1\nc1`
    act(() => RunFoldStore.setExpanded(runKey, true))
    expect(rows()).toEqual([...inside, 'c7'])
    expect(summary()).toBe('7 subagents · 3 working · 1 failed · 2 stopped · 1 finished')
    fireEvent.click(screen.getByRole('button'))
    expect(rows()).toEqual(['c7'])
  })

  it('folds the six failed calls kept outside into the run of the one that started, never twice', () => {
    kinds()
    const failed = ['c2', 'c3', 'c4', 'c5', 'c6', 'c7']
    for (const key of failed) status.set(key, 'failed')
    render(<Flow nodeStore={store(['c1', ...failed], new Set(failed))} inside={['c1']} trailing={failed} />)
    // One summary for all seven; it read "6 subagents · 6 failed" beside a lone seventh row.
    expect(summary()).toBe('7 subagents · 1 working · 6 failed')
    expect(rows()).toEqual(failed)
  })

  it('names the run and its size for every row, the taken failed call included (council round 23, item 1)', () => {
    kinds()
    status.set('c7', 'failed')
    type Seen = { readonly inside: readonly unknown[]; readonly absorbed: ReturnType<typeof useRunFoldAbsorbed> }
    const reads: Seen[] = []
    const nodeStore = store([...inside, 'c7'], new Set(['c7']))
    const Probe = (props: { readonly onRead: (seen: Seen) => void }) => {
      const absorbed = useRunFoldAbsorbed()
      const placements = useRunFoldPlacements(nodeStore, inside, ['c7'])
      props.onRead({
        inside: placements.map(placement => (placement === undefined ? undefined : { runKey: placement.runKey, size: placement.size })),
        absorbed,
      })
      return null
    }
    render(
      <RunFoldContext.Provider value={scope}>
        <Probe onRead={seen => reads.push(seen)} />
      </RunFoldContext.Provider>,
    )
    const seen = reads.at(-1)
    const run = { runKey: 'session-1\nc1', size: 7 }
    // Every row of the run shares one key and the count of its rows, so the rows can share a title column.
    expect(seen?.inside).toEqual(inside.map(() => run))
    expect(seen?.absorbed.get('c7')).toEqual(run)
  })
})

describe('the run summary row (council round 23, items 1 and 2)', () => {
  it('leads the failed clause with the cross and ends on the count, with no glyph after it', () => {
    kinds()
    status.set('c2', 'failed')
    render(<Flow nodeStore={store(['c1', 'c2', 'c3'], new Set())} inside={['c1', 'c2', 'c3']} trailing={[]} />)
    const row = screen.getByRole('button')
    expect(row.getAttribute('aria-label')).toBe('3 subagents · 2 working · 1 failed')
    // The failed clause reads "✕ 1 failed" in the failed ink, as every other count does.
    const failedClause = row.querySelector('[data-work-count-tone="failed"]')
    expect(failedClause?.textContent).toBe('1 failed')
    expect(failedClause?.querySelector('[data-slot="status-glyph"]')?.getAttribute('data-status')).toBe('failed')
    // Nothing trails the count: a red ✕ there read as a dismiss control.
    expect(row.querySelectorAll('[data-slot="status-glyph"]')).toHaveLength(1)
  })
})
