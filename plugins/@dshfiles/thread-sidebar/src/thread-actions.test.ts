import { PluginApiError, type ApiCaller } from '@dshfiles/dshx/api'
import { defineHost } from '@dshfiles/dshx/host'
import { createTestHost } from '@dshfiles/dshx/testing'
import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import { describe, expect, test } from 'vitest'
import { ThreadHostCallFailed } from './sidebar-errors.js'
import { createThreadActions as createEffectActions, type HostEffect, type ProjectRow, type ThreadActionDeps, type ThreadSummary } from './thread-actions.js'
import { threadActionsApi } from './thread-actions-api.js'

const signal = new AbortController().signal
const agent = (sessionId: string): ApiCaller => ({ kind: 'agent', sessionId })

const summary = (sessionId: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary => ({
  sessionId,
  updatedAt: 1,
  running: false,
  agentAvailable: false,
  ...overrides,
})

const project = (projectId: string, sessionIds: readonly string[] = []): ProjectRow => ({
  projectId,
  title: `project ${projectId}`,
  path: `/work/${projectId}`,
  sessionIds,
})

/** The Host verbs as the fixtures below write them: Promises for Host calls, plain values for registry reads. */
type FixtureDeps = {
  readonly [K in keyof ThreadActionDeps]: ThreadActionDeps[K] extends (...args: infer Args) => HostEffect<infer A>
    ? (...args: Args) => Promise<A>
    : ThreadActionDeps[K]
}

const hostVerb =
  <Args extends unknown[], A>(run: (...args: Args) => Promise<A>) =>
  (...args: Args): HostEffect<A> =>
    Effect.tryPromise({ try: () => run(...args), catch: cause => new ThreadHostCallFailed({ cause }) })

const effectDeps = (deps: FixtureDeps): ThreadActionDeps => ({
  ...deps,
  listSessions: hostVerb(deps.listSessions),
  sessionExists: hostVerb(deps.sessionExists),
  readTitles: hostVerb(deps.readTitles),
  listThreadRelations: hostVerb(deps.listThreadRelations),
  searchThreadContent: hostVerb(deps.searchThreadContent),
  threadDirectories: hostVerb(deps.threadDirectories),
  setSettled: hostVerb(deps.setSettled),
  archive: hostVerb(deps.archive),
  unarchive: hostVerb(deps.unarchive),
  pin: hostVerb(deps.pin),
  unpin: hostVerb(deps.unpin),
  rename: hostVerb(deps.rename),
  fork: hostVerb(deps.fork),
  continueIn: hostVerb(deps.continueIn),
  create: hostVerb(deps.create),
  prompt: hostVerb(deps.prompt),
  watch: hostVerb(deps.watch),
  ownWorkspaceFor: hostVerb(deps.ownWorkspaceFor),
  stop: hostVerb(deps.stop),
  selectModel: hostVerb(deps.selectModel),
  inspectProject: hostVerb(deps.inspectProject),
  registerProject: hostVerb(deps.registerProject),
  renameProject: hostVerb(deps.renameProject),
  deleteProject: hostVerb(deps.deleteProject),
  reorderProject: hostVerb(deps.reorderProject),
  moveSession: hostVerb(deps.moveSession),
})

/** The actions as an API caller awaits them, with the call's abort signal interrupting the action. */
const createThreadActions = (deps: FixtureDeps) => {
  const actions = createEffectActions(effectDeps(deps))
  const call =
    <Input, A>(action: (context: { readonly input: Input; readonly caller: ApiCaller }) => Effect.Effect<A, PluginApiError>) =>
    (context: { readonly input: Input; readonly caller: ApiCaller; readonly signal: AbortSignal }): Promise<A> =>
      Effect.runPromise(action({ input: context.input, caller: context.caller }), { signal: context.signal })
  return {
    list: call(actions.list),
    status: call(actions.status),
    references: call(actions.references),
    archive: call(actions.archive),
    unarchive: call(actions.unarchive),
    settle: call(actions.settle),
    unsettle: call(actions.unsettle),
    pin: call(actions.pin),
    unpin: call(actions.unpin),
    rename: call(actions.rename),
    fork: call(actions.fork),
    continueIn: call(actions.continueIn),
    create: call(actions.create),
    prompt: call(actions.prompt),
    stop: call(actions.stop),
    selectModel: call(actions.selectModel),
    fanOut: call(actions.fanOut),
    projectList: () => Effect.runPromise(actions.projectList()),
    threadDirectories: (input: { readonly projectPaths: readonly string[] }) => Effect.runPromise(actions.threadDirectories(input)),
    projectRegister: call(actions.projectRegister),
    projectRename: call(actions.projectRename),
    projectDelete: call(actions.projectDelete),
    projectReorder: call(actions.projectReorder),
    move: call(actions.move),
  }
}

const createDeps = (overrides: Partial<FixtureDeps> = {}): FixtureDeps => ({
  listSessions: async () => [summary('session-a'), summary('session-b')],
  sessionExists: async () => true,
  readTitles: async ids => new Map(ids.map(id => [id, `title ${id}`])),
  listThreadRelations: async () => [],
  searchThreadContent: async () => [],
  projects: () => [],
  threadDirectories: async () => new Map(),
  archivedSessionIds: () => [],
  pinnedSessionIds: () => [],
  settledSessionIds: () => [],
  setSettled: async () => ['session-a'],
  archive: async () => ['session-a'],
  unarchive: async () => [],
  pin: async () => ['session-a'],
  unpin: async () => [],
  rename: async (_sessionId, title) => ({ title }),
  fork: async () => ({ sessionId: 'session-fork' }),
  continueIn: async () => ({ sessionId: 'session-continued' }),
  create: async () => ({ sessionId: 'session-new' }),
  prompt: async () => undefined,
  watch: async () => undefined,
  ownWorkspaceFor: async projectId => projectId,
  stop: async () => undefined,
  selectModel: async input => ({ provider: input.provider, model: input.model }),
  inspectProject: async path => ({
    path,
    kind: 'git',
    repositoryRoot: path,
    remoteUrl: 'https://example.test/repo.git',
    defaultBranch: 'main',
    gitAbove: false,
    brokenJjMetadata: false,
    canEnableJujutsu: true,
    reason: null,
  }),
  registerProject: async (path, title) => ({ projectId: 'project-1', title: title ?? path, path, created: true }),
  renameProject: async (projectId, title) => ({ projectId, title }),
  deleteProject: async () => undefined,
  reorderProject: async () => ['project-1'],
  moveSession: async () => ['session-a'],
  ...overrides,
})

const codeOf = (error: unknown): string | undefined => (error instanceof PluginApiError ? error.code : undefined)

describe('thread actions: fan out', () => {
  test('selects each model before prompting and keeps a failed model separate', async () => {
    const calls: string[] = []
    let created = 0
    const actions = createThreadActions(
      createDeps({
        create: async () => ({ sessionId: `session-${++created}` }),
        selectModel: async input => {
          calls.push(`select:${input.sessionId}:${input.model}`)
          return { provider: input.provider, model: input.model }
        },
        rename: async (sessionId, title) => {
          calls.push(`rename:${sessionId}:${title}`)
          return { title }
        },
        prompt: async input => {
          calls.push(`prompt:${input.sessionId}`)
          if (input.sessionId === 'session-2') throw new Error('prompt unavailable')
        },
      }),
    )
    const result = await actions.fanOut({
      input: {
        text: 'Compare these answers',
        projectId: 'project-1',
        models: [
          { provider: 'one', model: 'alpha' },
          { provider: 'two', model: 'beta' },
        ],
      },
      caller: agent('caller'),
      signal,
    })
    expect(result.results).toMatchObject([
      { sessionId: 'session-1', ok: true },
      { sessionId: 'session-2', ok: false, error: 'prompt unavailable' },
    ])
    expect(calls.indexOf('select:session-1:alpha')).toBeLessThan(calls.indexOf('prompt:session-1'))
    expect(calls.indexOf('select:session-2:beta')).toBeLessThan(calls.indexOf('prompt:session-2'))
    expect(calls).toContain('rename:session-1:Compare these answers · alpha')
  })
})

describe('thread actions: status', () => {
  test('reports each named thread as stored, archived and settled without listing or reading titles', async () => {
    const stored = new Set(['session-live', 'session-archived', 'session-settled'])
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => {
          throw new Error('status must not list threads')
        },
        readTitles: async () => {
          throw new Error('status must not read titles')
        },
        sessionExists: async sessionId => stored.has(sessionId),
        archivedSessionIds: () => ['session-archived'],
        settledSessionIds: () => ['session-settled'],
      }),
    )

    const result = await actions.status({
      input: { sessionIds: ['session-live', 'session-archived', 'session-settled', 'session-missing'] },
      caller: agent('caller'),
      signal,
    })

    expect(result.threads).toEqual([
      { sessionId: 'session-live', exists: true, archived: false, settled: false },
      { sessionId: 'session-archived', exists: true, archived: true, settled: false },
      { sessionId: 'session-settled', exists: true, archived: false, settled: true },
      { sessionId: 'session-missing', exists: false, archived: false, settled: false },
    ])
  })
})

describe('thread actions: list', () => {
  test('hides archived threads by default and reports pinned state', async () => {
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-a', { running: true }), summary('session-b')],
        archivedSessionIds: () => ['session-b'],
        pinnedSessionIds: () => ['session-a'],
      }),
    )

    const result = await actions.list({ input: {}, caller: agent('session-a'), signal })

    expect(result.threads).toEqual([
      {
        sessionId: 'session-a',
        title: 'title session-a',
        running: true,
        liveAgent: false,
        archived: false,
        pinned: true,
        settled: false,
        updatedAt: 1,
      },
    ])
    expect(result.total).toBe(1)
    expect(result.truncated).toBe(false)
  })

  test('restores archived threads on request and attaches their project', async () => {
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-b')],
        projects: () => [project('project-1', ['session-b'])],
        archivedSessionIds: () => ['session-b'],
      }),
    )

    const result = await actions.list({ input: { includeArchived: true }, caller: agent('session-a'), signal })

    expect(result.threads[0]).toMatchObject({
      sessionId: 'session-b',
      projectId: 'project-1',
      projectTitle: 'project project-1',
      archived: true,
    })
  })

  test('matches the query against the title and caps the page', async () => {
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-a'), summary('session-b'), summary('session-c')],
        readTitles: async ids => new Map([...ids.map((id): [string, string] => [id, id === 'session-c' ? 'needle' : `title ${id}`])]),
      }),
    )

    const result = await actions.list({ input: { query: 'needle', limit: 1 }, caller: agent('session-a'), signal })

    expect(result.threads.map(thread => thread.sessionId)).toEqual(['session-c'])
    expect(result.total).toBe(1)
  })

  test('folds titles only for the rows a plain page returns', async () => {
    const folded: string[][] = []
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [0, 1, 2, 3, 4].map(index => summary(`session-${String(index)}`, { updatedAt: 100 - index })),
        readTitles: async ids => {
          folded.push([...ids])
          return new Map(ids.map(id => [id, `title ${id}`]))
        },
      }),
    )

    const result = await actions.list({ input: { limit: 2 }, caller: agent('session-a'), signal })

    expect(folded).toEqual([['session-0', 'session-1']])
    expect(result.threads.map(thread => thread.title)).toEqual(['title session-0', 'title session-1'])
    expect(result.total).toBe(5)
    expect(result.truncated).toBe(true)
  })

  test('still folds every candidate title when a query can match past the page', async () => {
    const folded: string[][] = []
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [0, 1, 2].map(index => summary(`session-${String(index)}`, { updatedAt: 100 - index })),
        readTitles: async ids => {
          folded.push([...ids])
          return new Map(ids.map(id => [id, id === 'session-2' ? 'needle' : `title ${id}`]))
        },
      }),
    )

    const result = await actions.list({ input: { query: 'needle', limit: 1 }, caller: agent('session-a'), signal })

    expect(folded).toEqual([['session-0', 'session-1', 'session-2']])
    expect(result.threads.map(thread => thread.sessionId)).toEqual(['session-2'])
    expect(result.total).toBe(1)
    expect(result.truncated).toBe(false)
  })
})

describe('thread actions: settle', () => {
  test('settles the named thread and reports the set the Host now holds', async () => {
    const actions = createThreadActions(
      createDeps({
        setSettled: async (sessionId, settled) => {
          expect([sessionId, settled]).toEqual(['session-b', true])
          return ['session-b']
        },
      }),
    )

    expect(await actions.settle({ input: { sessionId: 'session-b' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-b',
    })
  })

  test('settles the calling thread when no sessionId is given and unsettles by id', async () => {
    const writes: { sessionId: string; settled: boolean }[] = []
    const actions = createThreadActions(
      createDeps({
        setSettled: async (sessionId, settled) => {
          writes.push({ sessionId, settled })
          return settled ? [sessionId] : []
        },
      }),
    )

    await actions.settle({ input: {}, caller: agent('session-self'), signal })
    expect(await actions.unsettle({ input: { sessionId: 'session-self' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-self',
    })
    expect(writes).toEqual([
      { sessionId: 'session-self', settled: true },
      { sessionId: 'session-self', settled: false },
    ])
  })

  test('reports a failed settle as a plugin error', async () => {
    const actions = createThreadActions(
      createDeps({
        setSettled: async () => {
          throw new Error('The thread-sidebar settings namespace is unavailable on this Host.')
        },
      }),
    )

    await expect(actions.settle({ input: { sessionId: 'session-b' }, caller: agent('session-a'), signal })).rejects.toThrow(
      'The thread-sidebar settings namespace is unavailable on this Host.',
    )
  })
})

describe('thread actions: archive', () => {
  test('archives the calling thread when the user asked to stop it', async () => {
    const requests: Array<{ sessionId: string; stopActivity: boolean }> = []
    const actions = createThreadActions(
      createDeps({
        archive: async (sessionId, stopActivity) => {
          requests.push({ sessionId, stopActivity })
          return [sessionId]
        },
      }),
    )

    const result = await actions.archive({ input: { stopActivity: true }, caller: agent('session-self'), signal })

    expect(requests).toEqual([{ sessionId: 'session-self', stopActivity: true }])
    expect(result).toEqual({
      status: 'archived',
      sessionId: 'session-self',
      activity: [],
    })
  })

  test('never stops work on its own: a running thread is refused with its activity', async () => {
    const refusal = Object.assign(new Error('session is active'), {
      code: 'workspace/session-active',
      details: { sessionId: 'session-b', activity: [{ kind: 'turn' }, { kind: 'job', items: [{ id: 'job-1' }] }] },
    })
    const calls: Array<{ sessionId: string; stopActivity: boolean }> = []
    const actions = createThreadActions(
      createDeps({
        archive: async (sessionId, stopActivity) => {
          calls.push({ sessionId, stopActivity })
          if (!stopActivity) return Promise.reject(refusal)
          return [sessionId]
        },
      }),
    )

    expect(await actions.archive({ input: { sessionId: 'session-b' }, caller: agent('session-a'), signal })).toEqual({
      status: 'refused-active',
      sessionId: 'session-b',
      activity: ['turn', 'job'],
    })
    expect(calls).toEqual([{ sessionId: 'session-b', stopActivity: false }])

    expect(await actions.archive({ input: { sessionId: 'session-b', stopActivity: true }, caller: agent('session-a'), signal })).toEqual({
      status: 'archived',
      sessionId: 'session-b',
      activity: [],
    })
  })

  test('archive and unarchive stay valid at the API boundary when the registry holds more than 2000 archived threads', async () => {
    const archived = Array.from({ length: 2500 }, (_, index) => `session-archived-${index}`)
    const actions = createThreadActions(
      createDeps({
        archivedSessionIds: () => archived,
        archive: async sessionId => [...archived, sessionId],
        unarchive: async () => archived,
      }),
    )
    const validate = <S extends Schema.Codec<unknown, unknown>>(output: S['Type'], schema: S | undefined) => {
      if (schema === undefined) throw new Error('method declares no output schema')
      return Schema.toStandardSchemaV1(schema, { parseOptions: { onExcessProperty: 'error' } })['~standard'].validate(output)
    }

    const archivedResult = await actions.archive({ input: { sessionId: 'session-b', stopActivity: true }, caller: agent('session-a'), signal })
    expect(validate(archivedResult, threadActionsApi.methods.archive.output)).toHaveProperty('value')
    const restored = await actions.unarchive({ input: { sessionId: 'session-archived-0' }, caller: agent('session-a'), signal })
    expect(validate(restored, threadActionsApi.methods.unarchive.output)).toHaveProperty('value')
  })

  test('pin, unpin, settle and unsettle stay valid at the API boundary with more than 2000 pinned or settled threads', async () => {
    const many = Array.from({ length: 2500 }, (_, index) => `session-many-${index}`)
    const actions = createThreadActions(
      createDeps({
        pinnedSessionIds: () => many,
        settledSessionIds: () => many,
        pin: async () => many,
        unpin: async () => many,
        setSettled: async () => many,
      }),
    )
    const validate = <S extends Schema.Codec<unknown, unknown>>(output: S['Type'], schema: S | undefined) => {
      if (schema === undefined) throw new Error('method declares no output schema')
      return Schema.toStandardSchemaV1(schema, { parseOptions: { onExcessProperty: 'error' } })['~standard'].validate(output)
    }
    const context = { input: { sessionId: 'session-b' }, caller: agent('session-a'), signal }

    expect(validate(await actions.pin(context), threadActionsApi.methods.pin.output)).toHaveProperty('value')
    expect(validate(await actions.unpin(context), threadActionsApi.methods.unpin.output)).toHaveProperty('value')
    expect(validate(await actions.settle(context), threadActionsApi.methods.settle.output)).toHaveProperty('value')
    expect(validate(await actions.unsettle(context), threadActionsApi.methods.unsettle.output)).toHaveProperty('value')
  })

  test('refuses an unknown target and maps a missing thread', async () => {
    const actions = createThreadActions(createDeps())
    await expect(actions.rename({ input: { title: 'x' }, caller: { kind: 'plugin', packageId: '@dshfiles/x' }, signal })).rejects.toMatchObject({
      code: 'thread-target-unknown',
    })

    const missing = createThreadActions(
      createDeps({
        archive: async () => Promise.reject(Object.assign(new Error('gone'), { code: 'session/not-found' })),
      }),
    )
    await expect(missing.archive({ input: { sessionId: 'session-z' }, caller: agent('session-a'), signal })).rejects.toSatisfy(
      error => codeOf(error) === 'thread-not-found',
    )
  })
})

describe('thread actions: lifecycle', () => {
  test('routes rename, fork, stop and model selection to the named thread', async () => {
    const renamed: string[] = []
    const forked: Array<{ sessionId: string; atSeq: number | undefined }> = []
    const stopped: string[] = []
    const actions = createThreadActions(
      createDeps({
        rename: async (sessionId, title) => {
          renamed.push(sessionId)
          return { title }
        },
        fork: async (sessionId, atSeq) => {
          forked.push({ sessionId, atSeq })
          return { sessionId: 'session-fork' }
        },
        stop: async sessionId => {
          stopped.push(sessionId)
        },
      }),
    )

    expect(await actions.rename({ input: { sessionId: 'session-b', title: 'Renamed' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-b',
      title: 'Renamed',
    })
    expect(await actions.fork({ input: { sessionId: 'session-b', atSeq: 7 }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-b',
      forkedSessionId: 'session-fork',
    })
    expect(await actions.stop({ input: { sessionId: 'session-b' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-b',
      accepted: true,
    })
    expect(await actions.selectModel({ input: { sessionId: 'session-b', provider: 'deepseek', model: 'v4' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-b',
      provider: 'deepseek',
      model: 'v4',
    })
    expect(renamed).toEqual(['session-b'])
    expect(forked).toEqual([{ sessionId: 'session-b', atSeq: 7 }])
    expect(stopped).toEqual(['session-b'])
  })

  test('creates a thread in the project that owns the directory, and keeps a bare cwd ungrouped', async () => {
    const created: Array<{ projectId?: string; cwd?: string }> = []
    const actions = createThreadActions(
      createDeps({
        projects: () => [project('project-1', [])],
        create: async input => {
          created.push(input)
          return { sessionId: 'session-new' }
        },
      }),
    )

    await actions.create({ input: { cwd: '/work/project-1' }, caller: agent('session-a'), signal })
    await actions.create({ input: { cwd: '/work/elsewhere' }, caller: agent('session-a'), signal })
    await actions.create({ input: { projectId: 'project-2', cwd: '/work/project-1' }, caller: agent('session-a'), signal })

    expect(created).toEqual([{ projectId: 'project-1' }, { cwd: '/work/elsewhere' }, { projectId: 'project-2' }])
  })

  test('starts a thread in its own workspace when the one it names already belongs to another thread', async () => {
    const created: Array<{ projectId?: string; cwd?: string }> = []
    const actions = createThreadActions(
      createDeps({
        projects: () => [project('thread-workspace', ['session-a'])],
        ownWorkspaceFor: async projectId => (projectId === 'thread-workspace' ? 'fresh-thread-workspace' : projectId),
        create: async input => {
          created.push(input)
          return { sessionId: 'session-new' }
        },
      }),
    )

    await actions.create({ input: { cwd: '/work/thread-workspace' }, caller: agent('session-a'), signal })
    await actions.create({ input: { projectId: 'project-1' }, caller: agent('session-a'), signal })

    expect(created).toEqual([{ projectId: 'fresh-thread-workspace' }, { projectId: 'project-1' }])
  })

  test('creates and names a thread, and keeps the new id when the title is refused', async () => {
    const created: Array<{ projectId?: string }> = []
    const actions = createThreadActions(
      createDeps({
        create: async input => {
          created.push(input)
          return { sessionId: 'session-new' }
        },
      }),
    )

    expect(await actions.create({ input: { projectId: 'project-1', title: 'Fresh' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-new',
      title: 'Fresh',
      notify: 'subscribed',
    })
    expect(created).toEqual([{ projectId: 'project-1' }])

    const refused = createThreadActions(createDeps({ rename: async () => Promise.reject(new Error('title refused')) }))
    expect(await refused.create({ input: { title: 'Fresh' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-new',
      notify: 'subscribed',
    })
  })

  test('starts the new thread with its first message, after naming it', async () => {
    const order: string[] = []
    const prompts: Array<{ sessionId: string; text: string; mode: 'queue' | 'steer' }> = []
    const actions = createThreadActions(
      createDeps({
        rename: async (_sessionId, title) => {
          order.push('rename')
          return { title }
        },
        prompt: async input => {
          order.push('prompt')
          prompts.push(input)
        },
      }),
    )

    expect(
      await actions.create({
        input: { projectId: 'project-1', title: 'Delegated brief', text: 'Investigate the flaky checkout test.\nDo not touch main.' },
        caller: agent('session-a'),
        signal,
      }),
    ).toEqual({ sessionId: 'session-new', title: 'Delegated brief', prompt: 'accepted', notify: 'subscribed' })
    expect(prompts).toEqual([{ sessionId: 'session-new', text: 'Investigate the flaky checkout test.\nDo not touch main.', mode: 'queue' }])
    expect(order).toEqual(['rename', 'prompt'])
  })

  test('leaves the title to the Host when only text is given', async () => {
    const prompts: string[] = []
    const actions = createThreadActions(
      createDeps({
        rename: async () => Promise.reject(new Error('nothing should rename')),
        prompt: async input => {
          prompts.push(input.text)
        },
      }),
    )

    expect(await actions.create({ input: { text: 'Fix the failing e2e journey' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-new',
      prompt: 'accepted',
      notify: 'subscribed',
    })
    expect(prompts).toEqual(['Fix the failing e2e journey'])
  })

  test('creates a blank thread when neither title nor text is given', async () => {
    let prompted = false
    const actions = createThreadActions(
      createDeps({
        prompt: async () => {
          prompted = true
        },
      }),
    )

    expect(await actions.create({ input: {}, caller: agent('session-a'), signal })).toEqual({ sessionId: 'session-new', notify: 'subscribed' })
    expect(prompted).toBe(false)
  })

  test('reports a refused first message with the created thread and the failed prompt in the result', async () => {
    const actions = createThreadActions(
      createDeps({
        prompt: async () => Promise.reject(Object.assign(new Error('prompt rejected'), { code: 'session/agent-busy' })),
      }),
    )

    expect(await actions.create({ input: { title: 'Brief', text: 'Do the work' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-new',
      title: 'Brief',
      prompt: 'refused',
      promptError: 'prompt rejected',
      notify: 'subscribed',
    })
  })

  test('queues a follow-up message by default and steers when asked', async () => {
    const prompts: Array<{ sessionId: string; text: string; mode: 'queue' | 'steer' }> = []
    const actions = createThreadActions(
      createDeps({
        prompt: async input => {
          prompts.push(input)
        },
      }),
    )

    expect(await actions.prompt({ input: { sessionId: 'session-b', text: 'First follow-up' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-b',
      mode: 'queue',
      accepted: true,
    })
    expect(await actions.prompt({ input: { sessionId: 'session-b', text: 'Change of plan', mode: 'steer' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-b',
      mode: 'steer',
      accepted: true,
    })
    expect(prompts).toEqual([
      { sessionId: 'session-b', text: 'First follow-up', mode: 'queue' },
      { sessionId: 'session-b', text: 'Change of plan', mode: 'steer' },
    ])
  })

  test('prompts the calling thread when no sessionId is given, and refuses without one', async () => {
    const prompts: string[] = []
    const actions = createThreadActions(
      createDeps({
        prompt: async input => {
          prompts.push(input.sessionId)
        },
      }),
    )

    await actions.prompt({ input: { text: 'Keep going' }, caller: agent('session-self'), signal })
    expect(prompts).toEqual(['session-self'])
    await expect(actions.prompt({ input: { text: 'Keep going' }, caller: { kind: 'plugin', packageId: '@dshfiles/x' }, signal })).rejects.toMatchObject({
      code: 'thread-target-unknown',
    })
  })

  test('reports a refused prompt as a plugin error naming the thread', async () => {
    const actions = createThreadActions(
      createDeps({
        prompt: async () => Promise.reject(Object.assign(new Error('current turn no longer accepts steering'), { code: 'session/agent-busy' })),
      }),
    )

    await expect(actions.prompt({ input: { sessionId: 'session-b', text: 'x', mode: 'steer' }, caller: agent('session-a'), signal })).rejects.toThrow(
      'current turn no longer accepts steering',
    )
  })
})

describe('thread actions: projects', () => {
  test('lists, registers, renames, reorders and deletes projects', async () => {
    const actions = createThreadActions(createDeps({ projects: () => [project('project-1', ['session-a', 'session-b'])] }))

    expect(await actions.projectList()).toEqual({
      projects: [{ projectId: 'project-1', title: 'project project-1', path: '/work/project-1', threadCount: 2 }],
    })
    expect(await actions.projectRegister({ input: { path: '/work/new', title: 'New' }, caller: agent('session-a'), signal })).toEqual({
      projectId: 'project-1',
      title: 'New',
      path: '/work/new',
      created: true,
      inspection: {
        path: '/work/new',
        kind: 'git',
        repositoryRoot: '/work/new',
        remoteUrl: 'https://example.test/repo.git',
        defaultBranch: 'main',
        gitAbove: false,
        brokenJjMetadata: false,
        canEnableJujutsu: true,
        reason: null,
      },
    })
    expect(await actions.projectRename({ input: { projectId: 'project-1', title: 'Renamed' }, caller: agent('session-a'), signal })).toEqual({
      projectId: 'project-1',
      title: 'Renamed',
    })
    expect(await actions.projectReorder({ input: { projectId: 'project-1' }, caller: agent('session-a'), signal })).toEqual({
      projectIds: ['project-1'],
    })
    expect(await actions.projectDelete({ input: { projectId: 'project-1' }, caller: agent('session-a'), signal })).toEqual({
      projectId: 'project-1',
      deleted: true,
    })
  })

  test('lists projects without the jj workspaces cut from them', async () => {
    const workspace = (projectId: string, path: string): ProjectRow => ({ projectId, title: path.split('/').at(-1) ?? path, path, sessionIds: [] })
    const actions = createThreadActions(
      createDeps({
        projects: () => [
          workspace('project-1', '/work/dshfiles'),
          workspace('workspace-1', '/work/dshfiles-threads/thread-1b7a8c'),
          workspace('workspace-2', '/work/dshfiles-threads/dshfiles-94a9c92d'),
          workspace('project-2', '/work/nixfiles'),
        ],
      }),
    )

    expect((await actions.projectList()).projects.map(project => project.projectId)).toEqual(['project-1', 'project-2'])
  })

  test('lists projects without thread workspaces a VCS provider keeps in a custom threads directory', async () => {
    const workspace = (projectId: string, path: string): ProjectRow => ({ projectId, title: path.split('/').at(-1) ?? path, path, sessionIds: [] })
    const asked: string[][] = []
    const projects = [workspace('project-1', '/work/dshfiles'), workspace('workspace-1', '/elsewhere/dshfiles/thread-1b7a8c')]
    const reporting = createThreadActions(
      createDeps({
        projects: () => projects,
        threadDirectories: async projectPaths => {
          asked.push([...projectPaths])
          return new Map([['/elsewhere/dshfiles', '/work/dshfiles']])
        },
      }),
    )
    const failing = createThreadActions(
      createDeps({
        projects: () => projects,
        threadDirectories: async () => {
          throw new Error('no provider')
        },
      }),
    )

    expect((await reporting.projectList()).projects.map(project => project.projectId)).toEqual(['project-1'])
    expect(asked).toEqual([['/work/dshfiles', '/elsewhere/dshfiles/thread-1b7a8c']])
    expect(await reporting.threadDirectories({ projectPaths: ['/work/dshfiles'] })).toEqual({
      directories: [{ threadsDirectory: '/elsewhere/dshfiles', repoRoot: '/work/dshfiles' }],
    })
    expect((await failing.projectList()).projects.map(project => project.projectId)).toEqual(['project-1', 'workspace-1'])
    expect(await failing.threadDirectories({ projectPaths: ['/work/dshfiles'] })).toEqual({ directories: [] })
  })

  test('moves a thread into a project', async () => {
    const moves: Array<{ projectId: string; sessionId: string; before: string | undefined }> = []
    const actions = createThreadActions(
      createDeps({
        moveSession: async (projectId, sessionId, beforeSessionId) => {
          moves.push({ projectId, sessionId, before: beforeSessionId })
          return [sessionId]
        },
      }),
    )

    expect(
      await actions.move({
        input: { sessionId: 'session-a', projectId: 'project-1', beforeSessionId: 'session-b' },
        caller: agent('session-a'),
        signal,
      }),
    ).toEqual({ sessionId: 'session-a', projectId: 'project-1', sessionIds: ['session-a'] })
    expect(moves).toEqual([{ projectId: 'project-1', sessionId: 'session-a', before: 'session-b' }])
  })
})

describe('thread actions: continue in another project', () => {
  const recording = (overrides: Partial<FixtureDeps> = {}) => {
    const continued: Array<{ sessionId: string; workspaceId: string; includeOpenTurn: boolean }> = []
    const settled: string[] = []
    const prompts: Array<{ sessionId: string; text: string }> = []
    const actions = createThreadActions(
      createDeps({
        ownWorkspaceFor: async projectId => `${projectId}-thread-workspace`,
        continueIn: async input => {
          continued.push(input)
          return { sessionId: 'session-continued' }
        },
        setSettled: async sessionId => {
          settled.push(sessionId)
          return [sessionId]
        },
        prompt: async input => {
          prompts.push({ sessionId: input.sessionId, text: input.text })
        },
        ...overrides,
      }),
    )
    return { actions, continued, settled, prompts }
  }

  test('forks an idle thread into the project workspace at its last completed turn and settles it', async () => {
    const { actions, continued, settled, prompts } = recording()

    expect(await actions.continueIn({ input: { sessionId: 'session-b', projectId: 'project-2' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-b',
      continuedSessionId: 'session-continued',
      projectId: 'project-2',
      workspaceId: 'project-2-thread-workspace',
      settled: true,
    })
    expect(continued).toEqual([{ sessionId: 'session-b', workspaceId: 'project-2-thread-workspace', includeOpenTurn: false }])
    expect(settled).toEqual(['session-b'])
    expect(prompts).toEqual([])
  })

  test('keeps the running turn of the calling thread and queues its first message', async () => {
    const { actions, continued, prompts } = recording({ listSessions: async () => [summary('session-a', { running: true })] })

    const result = await actions.continueIn({ input: { projectId: 'project-2', text: 'carry on here' }, caller: agent('session-a'), signal })

    expect(result).toMatchObject({ sessionId: 'session-a', continuedSessionId: 'session-continued', settled: true, prompt: 'accepted' })
    expect(continued).toEqual([{ sessionId: 'session-a', workspaceId: 'project-2-thread-workspace', includeOpenTurn: true }])
    expect(prompts).toEqual([{ sessionId: 'session-continued', text: 'carry on here' }])
  })

  test('refuses another thread while it runs, before creating anything', async () => {
    const { actions, continued, settled } = recording({ listSessions: async () => [summary('session-b', { running: true })] })

    const failure = await actions
      .continueIn({ input: { sessionId: 'session-b', projectId: 'project-2' }, caller: agent('session-a'), signal })
      .catch((error: unknown) => error)

    expect(codeOf(failure)).toBe('thread-running')
    expect(continued).toEqual([])
    expect(settled).toEqual([])
  })

  test('reports the continued thread even when the original cannot be settled', async () => {
    const { actions } = recording({
      setSettled: async () => {
        throw new Error('settings namespace unavailable')
      },
    })

    expect(await actions.continueIn({ input: { sessionId: 'session-b', projectId: 'project-2' }, caller: agent('session-a'), signal })).toMatchObject({
      continuedSessionId: 'session-continued',
      settled: false,
    })
  })

  test('names the missing project without settling the original', async () => {
    const { actions, settled } = recording({
      continueIn: async () => {
        throw Object.assign(new Error('workspace "gone" not found'), { code: 'workspace/not-found' })
      },
    })

    const failure = await actions
      .continueIn({ input: { sessionId: 'session-b', projectId: 'gone' }, caller: agent('session-a'), signal })
      .catch((error: unknown) => error)

    expect(codeOf(failure)).toBe('project-not-found')
    expect(settled).toEqual([])
  })
})

describe('thread actions: references', () => {
  test('lists children and mentioning threads, titled, newest lineage first', async () => {
    const searched: Array<{ query: string; limit: number }> = []
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-seed'), summary('session-fork', { updatedAt: 30 }), summary('session-mention', { updatedAt: 90 })],
        listThreadRelations: async () => [
          { sessionId: 'session-fork', parentSessionId: 'session-seed' },
          { sessionId: 'session-mention', parentSessionId: null },
        ],
        searchThreadContent: async (query, limit) => {
          searched.push({ query, limit })
          return [{ sessionId: 'session-mention' }]
        },
      }),
    )

    expect(await actions.references({ input: { sessionId: 'session-seed' }, caller: agent('session-a'), signal })).toEqual({
      sessionId: 'session-seed',
      references: [
        { sessionId: 'session-fork', relation: 'fork', updatedAt: 30, title: 'title session-fork' },
        { sessionId: 'session-mention', relation: 'mention', updatedAt: 90, title: 'title session-mention' },
      ],
      omitted: 0,
      degraded: false,
    })
    expect(searched).toEqual([{ query: 'dsh-session:InNlc3Npb24tc2VlZCI', limit: 20 }])
  })

  test('a mention of a titled thread is found through its canonical URI, before the bare id', async () => {
    const searched: string[] = []
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-seed'), summary('session-mention', { updatedAt: 90 })],
        searchThreadContent: async query => {
          searched.push(query)
          // A titled mention records only its label, so the bare id matches nothing: the URI payload is the handle.
          return query.startsWith('dsh-session:') ? [{ sessionId: 'session-mention' }] : []
        },
      }),
    )

    const result = await actions.references({ input: { sessionId: 'session-seed' }, caller: agent('session-a'), signal })
    expect(result.references).toEqual([{ sessionId: 'session-mention', relation: 'mention', updatedAt: 90, title: 'title session-mention' }])
    expect(searched).toEqual(['dsh-session:InNlc3Npb24tc2VlZCI'])
  })

  test('an older message that recorded the bare id still answers after the URI query comes back empty', async () => {
    const searched: string[] = []
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-seed'), summary('session-mention', { updatedAt: 90 })],
        searchThreadContent: async query => {
          searched.push(query)
          return query.startsWith('dsh-session:') ? [] : [{ sessionId: 'session-mention' }]
        },
      }),
    )

    const result = await actions.references({ input: { sessionId: 'session-seed' }, caller: agent('session-a'), signal })
    expect(result.references).toEqual([{ sessionId: 'session-mention', relation: 'mention', updatedAt: 90, title: 'title session-mention' }])
    expect(searched).toEqual(['dsh-session:InNlc3Npb24tc2VlZCI', 'seed'])
  })

  test('a failed or slow content search still answers with lineage, marked degraded', async () => {
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-a'), summary('session-child')],
        listThreadRelations: async () => [{ sessionId: 'session-child', parentSessionId: 'session-a' }],
        searchThreadContent: async () => {
          throw new Error('session-search persistence observation did not stabilize')
        },
      }),
    )

    const result = await actions.references({ input: { sessionId: 'session-a' }, caller: agent('session-a'), signal })
    expect(result.degraded).toBe(true)
    expect(result.references).toEqual([{ sessionId: 'session-child', relation: 'fork', updatedAt: 1, title: 'title session-child' }])
  })

  test('retries a search that could not answer yet before calling the lookup degraded', async () => {
    let attempts = 0
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-seed'), summary('session-mention', { updatedAt: 90 })],
        searchThreadContent: async () => {
          attempts += 1
          if (attempts === 1) throw new Error('session-search persistence observation did not stabilize')
          return [{ sessionId: 'session-mention' }]
        },
      }),
    )

    const result = await actions.references({ input: { sessionId: 'session-seed' }, caller: agent('session-a'), signal })
    expect(attempts).toBe(2)
    expect(result.degraded).toBe(false)
    expect(result.references).toEqual([{ sessionId: 'session-mention', relation: 'mention', updatedAt: 90, title: 'title session-mention' }])
  })

  test('defaults to the calling thread and caps the requested limit', async () => {
    const actions = createThreadActions(
      createDeps({
        listSessions: async () => [summary('session-a'), summary('session-child')],
        listThreadRelations: async () => [{ sessionId: 'session-child', parentSessionId: 'session-a' }],
      }),
    )

    expect((await actions.references({ input: { limit: 500 }, caller: agent('session-a'), signal })).references).toHaveLength(1)
    expect((await actions.references({ input: {}, caller: agent('session-a'), signal })).sessionId).toBe('session-a')
    await expect(actions.references({ input: {}, caller: { kind: 'client' }, signal })).rejects.toThrow(/Pass sessionId/u)
  })
})

describe('thread actions: tool exposure', () => {
  test('every action is a uniquely named tool with a model-facing description', () => {
    const names = Object.values(threadActionsApi.methods).map(method => method.tool?.name)
    expect(names).toEqual([
      'thread_list',
      'thread_archive',
      'thread_unarchive',
      'thread_settle',
      'thread_unsettle',
      'thread_pin',
      'thread_unpin',
      'thread_rename',
      'thread_fork',
      'thread_continue_in',
      'thread_fan_out',
      'thread_create',
      'thread_prompt',
      'thread_stop',
      'thread_select_model',
      'thread_status',
      'thread_references',
      'project_list',
      'project_register',
      'project_rename',
      'project_delete',
      'project_reorder',
      'thread_move',
    ])
    expect(new Set(names).size).toBe(names.length)
    for (const method of Object.values(threadActionsApi.methods)) {
      expect(method.tool).toBeDefined()
      expect(method.description).toBeTruthy()
    }
  })

  test('only the read-only listings opt out of exclusive scheduling', () => {
    const readOnly = Object.values(threadActionsApi.methods)
      .filter(method => method.tool?.readOnly === true)
      .map(method => method.tool?.name)
    expect(readOnly).toEqual(['thread_list', 'thread_status', 'thread_references', 'project_list'])
  })
})

describe('registered thread_create placement parity', () => {
  test('publishes and dispatches explicit placement without legacy workspace preselection', async () => {
    const host = await createTestHost()
    const received: Array<Parameters<ThreadActionDeps['create']>[0]> = []
    let preselected = 0
    let unavailable = false
    const minted: string[] = []
    const actions = createEffectActions(
      effectDeps(
        createDeps({
          ownWorkspaceFor: async id => {
            preselected += 1
            return `${id}-legacy`
          },
          create: async input => {
            received.push(input)
            if (unavailable) throw new PluginApiError('No available workspace provider', { code: 'placement-provider-unavailable' })
            minted.push('created')
            return { sessionId: 'created' }
          },
        }),
      ),
    )
    const unused = () => {
      throw new Error('unused fixture method')
    }
    try {
      await host.mount(
        defineHost({
          name: '@dshfiles/thread-sidebar',
          apis: [
            threadActionsApi.host({
              list: unused,
              status: unused,
              references: unused,
              archive: unused,
              unarchive: unused,
              settle: unused,
              unsettle: unused,
              pin: unused,
              unpin: unused,
              rename: unused,
              fork: unused,
              continueIn: unused,
              prompt: unused,
              stop: unused,
              selectModel: unused,
              fanOut: unused,
              projectList: unused,
              projectRegister: unused,
              projectRename: unused,
              projectDelete: unused,
              projectReorder: unused,
              move: unused,
              create: context => Effect.runPromise(actions.create(context)),
            }),
          ],
        }),
        { packageId: '@dshfiles/thread-sidebar' },
      )
      const described = host.tools.get('thread_create')
      expect(described?.parameters).toMatchObject({
        properties: {
          placement: { oneOf: [{ properties: { kind: { enum: ['existing'] } } }, { properties: { kind: { enum: ['isolated'] }, base: { type: 'string' } } }] },
        },
      })
      await host.runTool({
        name: 'thread_create',
        arguments: { projectId: 'original', placement: { kind: 'isolated', base: 'exact/base' }, notifyCreator: false },
      })
      expect(received).toEqual([{ projectId: 'original', placement: { kind: 'isolated', base: 'exact/base' } }])
      expect(preselected).toBe(0)
      await host.runTool({ name: 'thread_create', arguments: { projectId: 'original', notifyCreator: false } })
      expect(received[1]).toEqual({ projectId: 'original-legacy' })
      expect(preselected).toBe(1)
      unavailable = true
      const refused = await host.runTool({
        name: 'thread_create',
        arguments: { projectId: 'original', placement: { kind: 'isolated', base: 'exact/base' }, notifyCreator: false },
      })
      expect(JSON.stringify(refused)).toContain('No available workspace provider')
      expect(minted).toHaveLength(2)
      expect(preselected).toBe(1)
    } finally {
      await host.dispose()
    }
  })
})
