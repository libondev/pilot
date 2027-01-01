import type { Agent } from '../../shared/agents/profile.js'
import type { ChatSession, ChatSubagentSummary } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { Model, Api } from '@earendil-works/pi-ai'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

const state = vi.hoisted(() => ({
  busy: new Set<string>(),
  settledListeners: new Map<string, Set<(outcome: 'done' | 'error' | 'aborted') => void>>(),
  summaries: new Map<string, ChatSubagentSummary[]>(),
  sessions: new Map<string, ChatSession>(),
  started: [] as unknown[],
  postedBoard: [] as unknown[],
}))

vi.mock('../../shared/chat/chat-store.js', () => ({
  startSession: (input: {
    id: string
    containerId: string
    agentId: string | null
    squadId: string | null
    parentSessionId: string
    subagentName: string
    subagentRole: string
    title: string
    model: { providerId: string; modelId: string }
    effort: string
    prompt: string
  }) => {
    state.started.push(input)
    state.sessions.set(input.id, {
      id: input.id,
      containerId: input.containerId,
      agentId: input.agentId,
      squadId: input.squadId,
      parentSessionId: input.parentSessionId,
      subagentName: input.subagentName,
      subagentRole: input.subagentRole,
      title: input.title,
      titleAuto: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      model: input.model,
      effort: input.effort as ChatSession['effort'],
      messages: [
        {
          id: `${input.id}-user`,
          seq: 1,
          role: 'user',
          content: input.prompt,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      todos: [],
    })
    state.busy.add(input.id)
    const list = state.summaries.get(input.parentSessionId) ?? []
    list.push({
      id: input.id,
      parentSessionId: input.parentSessionId,
      agentId: input.agentId,
      agentName: input.subagentName,
      role: input.subagentRole,
      model: input.model,
      title: input.title,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      runStatus: null,
      running: true,
      waiting: null,
      messageCount: 1,
    })
    state.summaries.set(input.parentSessionId, list)
  },
}))

vi.mock('../../shared/chat/shared-store.js', () => ({
  dispatchSeqOfThread: () => null,
  postSharedBoard: (_rootId: string, entry: unknown) => {
    state.postedBoard.push(entry)
    return entry
  },
}))

vi.mock('./chat-broadcast.js', () => ({
  emitSharedBoard: vi.fn(),
  listSubagentSummaries: (parentId: string) => state.summaries.get(parentId) ?? [],
}))

vi.mock('./chat-instance.js', () => ({
  instanceId: () => 'inst-test',
}))

vi.mock('./chat-run.js', () => ({
  beginTurn: vi.fn(),
  onRunSettled: (id: string, listener: (outcome: 'done' | 'error' | 'aborted') => void) => {
    let set = state.settledListeners.get(id)

    if (!set) {
      set = new Set()
      state.settledListeners.set(id, set)
    }

    set.add(listener)

    return () => {
      set?.delete(listener)
    }
  },
}))

vi.mock('./chat-runtime.js', () => ({
  abortRun: vi.fn(() => true),
  isBusy: (id: string) => state.busy.has(id),
}))

vi.mock('./pause-registry.js', () => ({
  pauseKindOf: () => null,
}))

vi.mock('./squad-runtime.js', () => ({
  buildSharedBrief: () => '',
  withSharedTools: (snapshot: unknown) => snapshot,
}))

vi.mock('./tools/index.js', () => ({
  agentToolSnapshot: () => ({ modes: {}, allow: null }),
}))

const { createSubagentManager } = await import('./chat-subagents.js')

const makeSession = (id: string, overrides: Partial<ChatSession> = {}): ChatSession => ({
  id,
  containerId: 'c-1',
  agentId: 'coordinator',
  squadId: 'dev-team',
  title: id,
  titleAuto: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  model: { providerId: 'openai', modelId: 'gpt-4o' },
  effort: 'default',
  messages: [],
  todos: [],
  ...overrides,
})

const makeAgent = (id: string, name: string): Agent => ({
  id,
  name,
  description: name,
  model: null,
  effort: null,
  prompt: '',
  profile: {
    tools: {},
    skillScope: 'inherit',
    skillNames: [],
    instructionScope: 'inherit',
  },
})

const provider: ModelProvider = {
  id: 'openai',
  name: 'OpenAI',
  protocol: 'openai-completions',
  baseUrl: 'https://api.example.com',
  models: [{ id: 'gpt-4o', name: 'GPT-4o' }],
} as ModelProvider

const model = { id: 'gpt-4o', provider: 'openai' } as Model<Api>

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

const emitSettled = (id: string, outcome: 'done' | 'error' | 'aborted') => {
  state.busy.delete(id)

  for (const list of state.summaries.values()) {
    for (const item of list) {
      if (item.id === id) {
        item.running = false
        item.runStatus = outcome === 'aborted' ? 'interrupted' : outcome
      }
    }
  }

  for (const listener of Array.from(state.settledListeners.get(id) ?? [])) {
    listener(outcome)
  }
}

type NotifyParentFn = (parentId: string, prompt: string, display: string) => Promise<void>

const makeManager = (notifyParent: NotifyParentFn, maxConcurrentSubagents?: number) =>
  createSubagentManager({
    queueActions: {
      withRunClaim: async (_id: string, fn: (run: unknown) => Promise<unknown>) => fn({}),
      send: vi.fn(async (id: string, text: string) => {
        const session = state.sessions.get(id)

        if (session) {
          session.messages.push({
            id: `${id}-user-${session.messages.length + 1}`,
            seq: session.messages.length + 1,
            role: 'user',
            content: text,
            createdAt: '2026-01-01T00:00:03.000Z',
          })
        }

        state.busy.add(id)

        for (const list of state.summaries.values()) {
          for (const item of list) {
            if (item.id === id) {
              item.running = true
              item.runStatus = null
              item.messageCount += 1
            }
          }
        }
      }),
      steer: vi.fn(async () => false),
      enqueue: vi.fn(async () => undefined),
    } as never,
    readSession: (id) => state.sessions.get(id),
    load: (id) => state.sessions.get(id)!,
    notifyParent,
    maxConcurrentSubagents,
  })

const makeHost = (manager: ReturnType<typeof createSubagentManager>, parent: ChatSession) =>
  manager.forParent({
    session: parent,
    providers: [provider],
    model,
    agent: null,
    roots: [],
    squadContext: {
      squad: null,
      leader: null,
      roster: [
        {
          agent: {
            ...makeAgent('worker', 'Worker'),
            path: '/worker.md',
            source: 'builtin',
            workspace: null,
            writable: false,
          },
          role: 'Edit',
        },
        {
          agent: {
            ...makeAgent('explore', 'Explore'),
            path: '/explore.md',
            source: 'builtin',
            workspace: null,
            writable: false,
          },
          role: 'Search',
        },
      ],
      activeAgents: [],
    },
    signal: new AbortController().signal,
  })

beforeEach(() => {
  state.busy.clear()
  state.settledListeners.clear()
  state.summaries.clear()
  state.sessions.clear()
  state.started.length = 0
  state.postedBoard.length = 0
})

describe('createSubagentManager', () => {
  it('keeps background tracking when read() peeks at a running child, and clears it once idle', async () => {
    const parent = makeSession('parent-1')
    state.sessions.set(parent.id, parent)
    const notifyParent = vi.fn<NotifyParentFn>(async () => undefined)
    const manager = makeManager(notifyParent)
    const host = makeHost(manager, parent)

    const spawned = await host.spawn({ agentId: 'worker', prompt: 'work', background: true })
    const child = state.sessions.get(spawned.id)!

    host.read(child.id)
    expect(manager.isTracked(parent.id, child.id)).toBe(true)

    child.messages.push({
      id: 'reply-1',
      seq: 2,
      role: 'assistant',
      content: 'Worker finished.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(child.id, 'done')
    manager.recordSettled(child, 'done')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(1)
    expect(notifyParent.mock.calls[0]?.[1]).toContain('Worker finished.')

    state.busy.add(parent.id)
    const second = await host.spawn({ agentId: 'explore', prompt: 'search', background: true })
    const secondChild = state.sessions.get(second.id)!
    secondChild.messages.push({
      id: 'reply-2',
      seq: 2,
      role: 'assistant',
      content: 'Explore finished.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(secondChild.id, 'done')
    manager.recordSettled(secondChild, 'done')
    host.read(secondChild.id)
    emitSettled(parent.id, 'done')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(1)
  })

  it('clears settled background report when wait() returns an already-idle child', async () => {
    const parent = makeSession('parent-2')
    state.sessions.set(parent.id, parent)
    state.busy.add(parent.id)
    const notifyParent = vi.fn<NotifyParentFn>(async () => undefined)
    const manager = makeManager(notifyParent)
    const host = makeHost(manager, parent)

    const spawned = await host.spawn({ agentId: 'worker', prompt: 'work', background: true })
    const child = state.sessions.get(spawned.id)!
    child.messages.push({
      id: 'reply-1',
      seq: 2,
      role: 'assistant',
      content: 'Done already.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(child.id, 'done')
    manager.recordSettled(child, 'done')

    const waited = await host.wait(child.id)
    expect(waited.text).toContain('Done already.')

    emitSettled(parent.id, 'done')
    await flushMicrotasks()
    expect(notifyParent).not.toHaveBeenCalled()
  })

  it('notifies the parent immediately when one background child settles while another is still running', async () => {
    const parent = makeSession('parent-3')
    state.sessions.set(parent.id, parent)
    const notifyParent = vi.fn<NotifyParentFn>(async () => undefined)
    const manager = makeManager(notifyParent)
    const host = makeHost(manager, parent)

    const first = await host.spawn({ agentId: 'explore', prompt: 'fast task', background: true })
    const second = await host.spawn({ agentId: 'worker', prompt: 'slow task', background: true })
    const firstChild = state.sessions.get(first.id)!
    const secondChild = state.sessions.get(second.id)!

    firstChild.messages.push({
      id: 'r1',
      seq: 2,
      role: 'assistant',
      content: 'Fast failure.',
      error: 'rate limit',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(firstChild.id, 'error')
    manager.recordSettled(firstChild, 'error')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(1)
    expect(notifyParent.mock.calls[0]?.[1]).toContain('Fast failure.')
    expect(notifyParent.mock.calls[0]?.[1]).toContain('1 other background task is still running')

    secondChild.messages.push({
      id: 'r2',
      seq: 2,
      role: 'assistant',
      content: 'Slow done.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(secondChild.id, 'done')
    manager.recordSettled(secondChild, 'done')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(2)
    expect(notifyParent.mock.calls[1]?.[1]).toContain('Slow done.')
    expect(notifyParent.mock.calls[1]?.[1]).toContain(
      'Background subagent task(s) finished. Synthesize the results or take the next step for the user.',
    )
  })

  it('flushes a child settled while the parent is busy processing the first notification', async () => {
    const parent = makeSession('parent-4')
    state.sessions.set(parent.id, parent)
    let releaseFirst!: () => void
    const firstNotify = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const notifyParent = vi.fn<NotifyParentFn>(async () => {
      if (notifyParent.mock.calls.length === 1) {
        await firstNotify
      }
    })
    const manager = makeManager(notifyParent)
    const host = makeHost(manager, parent)

    const first = await host.spawn({ agentId: 'explore', prompt: 'one', background: true })
    const second = await host.spawn({ agentId: 'worker', prompt: 'two', background: true })
    const firstChild = state.sessions.get(first.id)!
    const secondChild = state.sessions.get(second.id)!

    firstChild.messages.push({
      id: 'r1',
      seq: 2,
      role: 'assistant',
      content: 'First.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(firstChild.id, 'done')
    manager.recordSettled(firstChild, 'done')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(1)

    state.busy.add(parent.id)
    secondChild.messages.push({
      id: 'r2',
      seq: 2,
      role: 'assistant',
      content: 'Second.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(secondChild.id, 'done')
    manager.recordSettled(secondChild, 'done')
    releaseFirst()
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(1)

    emitSettled(parent.id, 'done')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(2)
    expect(notifyParent.mock.calls[1]?.[1]).toContain('Second.')
  })

  it('enforces maxConcurrentSubagents and allows spawning after a child finishes', async () => {
    const parent = makeSession('parent-5')
    state.sessions.set(parent.id, parent)
    const manager = makeManager(
      vi.fn(async () => undefined),
      2,
    )
    const host = makeHost(manager, parent)

    const first = await host.spawn({ agentId: 'explore', prompt: 'one', background: true })
    await host.spawn({ agentId: 'worker', prompt: 'two', background: true })

    await expect(
      host.spawn({ agentId: 'worker', prompt: 'three', background: true }),
    ).rejects.toThrow('2 subagent(s) are already running (limit: 2)')

    emitSettled(first.id, 'done')
    await expect(
      host.spawn({ agentId: 'worker', prompt: 'three', background: true }),
    ).resolves.toMatchObject({ status: 'running' })
  })

  it('supports re-tracking an idle child so a subsequent retry notifies the parent', async () => {
    const parent = makeSession('parent-6')
    state.sessions.set(parent.id, parent)
    const child = makeSession('child-6', {
      parentSessionId: parent.id,
      agentId: 'worker',
      subagentName: 'Worker',
    })
    state.sessions.set(child.id, child)
    const notifyParent = vi.fn<NotifyParentFn>(async () => undefined)
    const manager = makeManager(notifyParent)

    expect(manager.isTracked(parent.id, child.id)).toBe(false)
    manager.trackChild(parent.id, child.id)
    expect(manager.isTracked(parent.id, child.id)).toBe(true)

    child.messages.push({
      id: 'retry-reply',
      seq: 2,
      role: 'assistant',
      content: 'Recovered after retry.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    manager.recordSettled(child, 'done')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(1)
    expect(notifyParent.mock.calls[0]?.[1]).toContain('Recovered after retry.')
  })

  it('prefers squad member model and effort overrides over the agent defaults', async () => {
    const parent = makeSession('parent-7')
    state.sessions.set(parent.id, parent)
    const manager = makeManager(vi.fn<NotifyParentFn>(async () => undefined))
    const host = manager.forParent({
      session: parent,
      providers: [
        {
          id: 'openai',
          name: 'OpenAI',
          protocol: 'openai-completions',
          baseUrl: 'https://api.example.com',
          models: [
            { id: 'gpt-4o', name: 'GPT-4o', thinkingLevels: ['low', 'medium', 'high'] },
            { id: 'gpt-4o-mini', name: 'GPT-4o mini', thinkingLevels: ['low', 'medium', 'high'] },
          ],
        } as unknown as ModelProvider,
      ],
      model,
      agent: null,
      roots: [],
      squadContext: {
        squad: null,
        leader: null,
        roster: [
          {
            agent: {
              ...makeAgent('explore', 'Explore'),
              model: { providerId: 'openai', modelId: 'gpt-4o' },
              effort: 'high',
              path: '/explore.md',
              source: 'builtin',
              workspace: null,
              writable: false,
            },
            role: 'Search',
            model: { providerId: 'openai', modelId: 'gpt-4o-mini' },
            effort: 'low',
          },
        ],
        activeAgents: [],
      },
      signal: new AbortController().signal,
    })

    await host.spawn({ agentId: 'explore', prompt: 'search', background: true })
    const started = state.started.at(-1) as {
      model: { providerId: string; modelId: string }
      effort: string
    }

    expect(started.model).toEqual({ providerId: 'openai', modelId: 'gpt-4o-mini' })
    expect(started.effort).toBe('low')
  })

  it('treats explicit null squad member overrides as clearing the agent defaults', async () => {
    const parent = makeSession('parent-8')
    state.sessions.set(parent.id, parent)
    const manager = makeManager(vi.fn<NotifyParentFn>(async () => undefined))
    const host = manager.forParent({
      session: parent,
      providers: [
        {
          id: 'openai',
          name: 'OpenAI',
          protocol: 'openai-completions',
          baseUrl: 'https://api.example.com',
          models: [
            { id: 'gpt-4o', name: 'GPT-4o', thinkingLevels: ['low', 'medium', 'high'] },
            { id: 'gpt-4o-mini', name: 'GPT-4o mini', thinkingLevels: ['low', 'medium', 'high'] },
          ],
        } as unknown as ModelProvider,
      ],
      model,
      agent: null,
      roots: [],
      squadContext: {
        squad: null,
        leader: null,
        roster: [
          {
            agent: {
              ...makeAgent('explore', 'Explore'),
              model: { providerId: 'openai', modelId: 'gpt-4o-mini' },
              effort: 'low',
              path: '/explore.md',
              source: 'builtin',
              workspace: null,
              writable: false,
            },
            role: 'Search',
            model: null,
            effort: null,
          },
        ],
        activeAgents: [],
      },
      signal: new AbortController().signal,
    })

    await host.spawn({ agentId: 'explore', prompt: 'search', background: true })
    const started = state.started.at(-1) as {
      model: { providerId: string; modelId: string }
      effort: string
    }

    expect(started.model).toEqual({ providerId: 'openai', modelId: 'gpt-4o' })
    expect(started.effort).toBe('default')
  })

  it('continues an idle child session synchronously without posting a duplicate dispatch', async () => {
    const parent = makeSession('parent-9')
    state.sessions.set(parent.id, parent)
    const attachChildSession = vi.fn()
    const manager = makeManager(vi.fn<NotifyParentFn>(async () => undefined))
    const host = manager.forParent({
      session: parent,
      providers: [provider],
      model,
      agent: null,
      roots: [],
      squadContext: {
        squad: null,
        leader: null,
        roster: [
          {
            agent: {
              ...makeAgent('worker', 'Worker'),
              path: '/worker.md',
              source: 'builtin',
              workspace: null,
              writable: false,
            },
            role: 'Edit',
          },
        ],
        activeAgents: [],
      },
      signal: new AbortController().signal,
      attachChildSession,
    })

    const spawned = await host.spawn({ agentId: 'worker', prompt: 'first task', background: true })
    const child = state.sessions.get(spawned.id)!
    child.messages.push({
      id: 'reply-1',
      seq: 2,
      role: 'assistant',
      content: 'Turn 1 done.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(child.id, 'done')
    manager.recordSettled(child, 'done')
    state.postedBoard.length = 0

    const resumePromise = host.resume({
      subagentId: child.id,
      agentId: 'worker',
      prompt: 'fix review comment',
      parentToolCallId: 'call-resume-1',
    })
    await flushMicrotasks()

    expect(attachChildSession).toHaveBeenCalledWith('call-resume-1', child.id)
    expect(state.postedBoard).toHaveLength(0)

    child.messages.push({
      id: 'reply-2',
      seq: 4,
      role: 'assistant',
      content: 'Turn 2 done.',
      createdAt: '2026-01-01T00:00:04.000Z',
    })
    emitSettled(child.id, 'done')

    const result = await resumePromise
    expect(result.id).toBe(child.id)
    expect(result.status).toBe('done')
    expect(result.text).toContain('Turn 2 done.')
  })

  it('continues an idle child session in the background and notifies the parent on settle', async () => {
    const parent = makeSession('parent-10')
    state.sessions.set(parent.id, parent)
    const notifyParent = vi.fn<NotifyParentFn>(async () => undefined)
    const manager = makeManager(notifyParent)
    const host = makeHost(manager, parent)

    const spawned = await host.spawn({ agentId: 'worker', prompt: 'first', background: true })
    const child = state.sessions.get(spawned.id)!
    child.messages.push({
      id: 'reply-1',
      seq: 2,
      role: 'assistant',
      content: 'Turn 1 done.',
      createdAt: '2026-01-01T00:00:02.000Z',
    })
    emitSettled(child.id, 'done')
    manager.recordSettled(child, 'done')
    await flushMicrotasks()
    notifyParent.mockClear()

    const resumed = await host.resume({
      subagentId: child.id,
      agentId: 'worker',
      prompt: 'second',
      background: true,
    })

    expect(resumed.status).toBe('running')
    expect(resumed.id).toBe(child.id)
    expect(resumed.text).toContain('Continued background task for Worker')
    expect(manager.isTracked(parent.id, child.id)).toBe(true)

    child.messages.push({
      id: 'reply-2',
      seq: 4,
      role: 'assistant',
      content: 'Turn 2 finished.',
      createdAt: '2026-01-01T00:00:04.000Z',
    })
    emitSettled(child.id, 'done')
    manager.recordSettled(child, 'done')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(1)
    expect(notifyParent.mock.calls[0]?.[1]).toContain('Turn 2 finished.')
  })

  it('rejects resume for wrong parent, mismatched agent, busy child, or concurrency limit', async () => {
    const parent = makeSession('parent-11')
    const otherParent = makeSession('parent-other')
    state.sessions.set(parent.id, parent)
    state.sessions.set(otherParent.id, otherParent)

    const manager = makeManager(
      vi.fn<NotifyParentFn>(async () => undefined),
      1,
    )
    const host = makeHost(manager, parent)
    const otherHost = makeHost(manager, otherParent)

    const spawned = await host.spawn({ agentId: 'worker', prompt: 'work', background: true })
    const child = state.sessions.get(spawned.id)!

    await expect(otherHost.resume({ subagentId: child.id, prompt: 'steal' })).rejects.toThrow(
      `No subagent "${child.id}" belongs to this conversation.`,
    )

    await expect(
      host.resume({ subagentId: child.id, agentId: 'explore', prompt: 'wrong role' }),
    ).rejects.toThrow('belongs to "worker", not "explore"')

    await expect(
      host.resume({ subagentId: child.id, agentId: 'worker', prompt: 'still running' }),
    ).rejects.toThrow('is currently running')

    emitSettled(child.id, 'done')
    await host.spawn({ agentId: 'explore', prompt: 'fills slot', background: true })

    await expect(
      host.resume({ subagentId: child.id, agentId: 'worker', prompt: 'over limit' }),
    ).rejects.toThrow('Cannot continue subagent: 1 subagent(s) are already running (limit: 1)')
  })

  it('holds background child changes until flushed to notifyParent and clears on drain', async () => {
    const parent = makeSession('parent-bg-changes')
    state.sessions.set(parent.id, parent)
    state.busy.add(parent.id)
    const notifyParent = vi.fn<NotifyParentFn>(async () => undefined)
    const manager = makeManager(notifyParent)
    const host = makeHost(manager, parent)

    const spawned = await host.spawn({ agentId: 'worker', prompt: 'edit', background: true })
    const child = state.sessions.get(spawned.id)!
    child.messages.push({
      id: 'reply-1',
      seq: 2,
      role: 'assistant',
      content: 'Edited.',
      createdAt: '2026-01-01T00:00:02.000Z',
      parts: [
        {
          id: 'changes',
          type: 'changes',
          seq: 1,
          files: [{ path: '/repo/a.ts', status: 'modified', added: 2, removed: 1 }],
        },
      ],
    })
    emitSettled(child.id, 'done')
    manager.recordSettled(child, 'done')
    await flushMicrotasks()

    expect(notifyParent).not.toHaveBeenCalled()
    expect(manager.takePendingChanges(parent.id)).toEqual([])

    state.busy.delete(parent.id)
    emitSettled(parent.id, 'done')
    await flushMicrotasks()

    expect(notifyParent).toHaveBeenCalledTimes(1)
    expect(manager.takePendingChanges(parent.id)).toEqual([
      {
        path: '/repo/a.ts',
        status: 'modified',
        added: 2,
        removed: 1,
        sessionId: child.id,
        seq: 1,
      },
    ])
    expect(manager.takePendingChanges(parent.id)).toEqual([])
  })

  it('transfers latest changes via wait, read, and markReportedByBoard without duplicating or leaking direct turns', async () => {
    const parent = makeSession('parent-sync-changes')
    state.sessions.set(parent.id, parent)
    const notifyParent = vi.fn<NotifyParentFn>(async () => undefined)
    const manager = makeManager(notifyParent)
    const host = makeHost(manager, parent)

    // 1. Sync wait collects latest changes; a second wait on the idle child does not duplicate them.
    const spawned = await host.spawn({ agentId: 'worker', prompt: 'edit', background: true })
    const child = state.sessions.get(spawned.id)!
    state.busy.add(child.id)
    const waitPromise = host.wait(child.id)
    child.messages.push({
      id: 'reply-1',
      seq: 2,
      role: 'assistant',
      content: 'Turn 1 edited.',
      createdAt: '2026-01-01T00:00:02.000Z',
      parts: [
        {
          id: 'changes',
          type: 'changes',
          seq: 1,
          files: [{ path: '/repo/sync.ts', status: 'created', added: 5, removed: 0 }],
        },
      ],
    })
    emitSettled(child.id, 'done')
    await waitPromise
    await host.wait(child.id)
    expect(manager.takePendingChanges(parent.id)).toEqual([
      {
        path: '/repo/sync.ts',
        status: 'created',
        added: 5,
        removed: 0,
        sessionId: child.id,
        seq: 1,
      },
    ])

    // 2. Resuming for a read-only turn (no changes on latest reply) does not re-emit Turn 1 edits.
    const readOnlyResume = host.resume({ subagentId: child.id, prompt: 'summarize' })
    await flushMicrotasks()
    child.messages.push({
      id: 'reply-2',
      seq: 4,
      role: 'assistant',
      content: 'Read-only summary.',
      createdAt: '2026-01-01T00:00:04.000Z',
    })
    emitSettled(child.id, 'done')
    await readOnlyResume
    expect(manager.takePendingChanges(parent.id)).toEqual([])

    // 3. markReportedByBoard while busy captures changes when the child later settles.
    const boardSpawned = await host.spawn({ agentId: 'worker', prompt: 'board', background: true })
    const boardChild = state.sessions.get(boardSpawned.id)!
    state.busy.add(boardChild.id)
    manager.markReportedByBoard(parent.id, boardChild.id)
    boardChild.messages.push({
      id: 'reply-b1',
      seq: 2,
      role: 'assistant',
      content: 'Reported on board.',
      createdAt: '2026-01-01T00:00:06.000Z',
      parts: [
        {
          id: 'changes',
          type: 'changes',
          seq: 1,
          files: [{ path: '/repo/board.ts', status: 'modified', added: 1, removed: 1 }],
        },
      ],
    })
    state.busy.delete(boardChild.id)
    manager.recordSettled(boardChild, 'done')
    expect(manager.takePendingChanges(parent.id)).toEqual([
      {
        path: '/repo/board.ts',
        status: 'modified',
        added: 1,
        removed: 1,
        sessionId: boardChild.id,
        seq: 1,
      },
    ])

    // 4. Untracked direct child settlement does not leak changes into the parent.
    boardChild.messages.push({
      id: 'reply-b2',
      seq: 4,
      role: 'assistant',
      content: 'Direct user edit.',
      createdAt: '2026-01-01T00:00:08.000Z',
      parts: [
        {
          id: 'changes',
          type: 'changes',
          seq: 3,
          files: [{ path: '/repo/direct.ts', status: 'modified', added: 9, removed: 0 }],
        },
      ],
    })
    manager.recordSettled(boardChild, 'done')
    expect(manager.takePendingChanges(parent.id)).toEqual([])

    // 5. read() on a settled background child transfers its stored changes.
    state.busy.add(parent.id)
    const readSpawned = await host.spawn({ agentId: 'worker', prompt: 'read-me', background: true })
    const readChild = state.sessions.get(readSpawned.id)!
    readChild.messages.push({
      id: 'reply-r1',
      seq: 2,
      role: 'assistant',
      content: 'Done.',
      createdAt: '2026-01-01T00:00:10.000Z',
      parts: [
        {
          id: 'changes',
          type: 'changes',
          seq: 1,
          files: [{ path: '/repo/read.ts', status: 'created', added: 2, removed: 0 }],
        },
      ],
    })
    emitSettled(readChild.id, 'done')
    manager.recordSettled(readChild, 'done')
    host.read(readChild.id)
    expect(manager.takePendingChanges(parent.id)).toEqual([
      {
        path: '/repo/read.ts',
        status: 'created',
        added: 2,
        removed: 0,
        sessionId: readChild.id,
        seq: 1,
      },
    ])
  })
})
