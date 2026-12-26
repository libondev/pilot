import type { ContextBudget } from '../../shared/chat/chat-budget.js'
import type { ChatMessage, ChatSession } from '../../shared/chat/chat.js'
import type { CompactionInput, CompactionResult } from './chat-compaction.js'
import type { ContextRoomDeps } from './chat-room.js'
import type { Message } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../../shared/storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-room-'))
setDataDirForTest(home)

const { defaultChatContainerId } = await import('../../shared/chat/chat.js')
const { closeChatDatabase } = await import('../../shared/chat/chat-db.js')
const { readSessionPruneBefore, updateSessionCompaction } =
  await import('../../shared/chat/chat-compaction-store.js')
const { deleteChatSession, readChatSession, startSession } =
  await import('../../shared/chat/chat-store.js')
const { createContextRoom } = await import('./chat-room.js')

const sessionId = '22222222-2222-4222-8222-222222222222'
const owner = 'room-test'

const seedSession = () => {
  deleteChatSession(sessionId, owner)
  startSession({
    id: sessionId,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'first',
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })

  return readChatSession(sessionId) as ChatSession
}

const budget: ContextBudget = {
  contextWindow: 4000,
  maxTokens: 100,
  summaryBudget: 100,
  summaryLimit: 300,
  trigger: 100,
  target: 50,
  minReduction: 20,
}

const bigMessage = (text = 'x'.repeat(4000)): Message =>
  ({ role: 'user', content: text, timestamp: 0 }) as Message

const compaction = {
  segments: [{ summary: 'sum', coveredSeq: 1, createdAt: '2026-01-01T00:00:00.000Z', tools: [] }],
  compactedSeq: 1,
  compactedAt: '2026-01-01T00:00:00.000Z',
  estimatedTokens: 50,
}

const fakeCompaction = (
  result: CompactionResult,
  inputs: CompactionInput[],
): ContextRoomDeps['runCompaction'] =>
  (async (input: { request: () => CompactionInput | Promise<CompactionInput> }) => {
    inputs.push(await input.request())

    return { kind: 'done' as const, additionalContext: [], result }
  }) as ContextRoomDeps['runCompaction']

const makeRoom = (
  session: ChatSession,
  options: {
    events?: string[]
    messages?: Message[]
    inputs?: CompactionInput[]
    deps?: Partial<ContextRoomDeps>
  } = {},
) => {
  const events = options.events ?? []
  const inputs = options.inputs ?? []
  let messages = options.messages ?? [bigMessage()]
  const deps: ContextRoomDeps = {
    session,
    provider: {
      id: 'test',
      name: 'Test',
      baseUrl: 'http://localhost',
      protocol: 'openai-completions',
      auth: 'none',
      models: [{ id: 'm', name: 'M' }],
    },
    models: {} as ContextRoomDeps['models'],
    model: {} as ContextRoomDeps['model'],
    systemPrompt: 'system',
    tools: [],
    fixed: { systemPrompt: 0, tools: 0 },
    budget,
    signal: new AbortController().signal,
    initialPruneBefore: 0,
    messages: () => messages,
    setMessages: (next) => {
      messages = next
      events.push('messages')
    },
    hookCtx: () => ({}) as ReturnType<ContextRoomDeps['hookCtx']>,
    snapshotReply: () => events.push('snapshot'),
    pushHookContext: (text) => events.push(`hook:${text}`),
    setCompacting: (compacting) => events.push(`compacting:${compacting}`),
    runCompaction: fakeCompaction({ status: 'noop', reason: 'no-reduction' }, inputs),
    ...options.deps,
  }
  const room = createContextRoom(deps)

  return { room, events, inputs }
}

beforeEach(() => {
  seedSession()
})

afterAll(() => {
  deleteChatSession(sessionId, owner)
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

describe('context room', () => {
  it('keeps the prompt update after a compaction rewrites the replay', async () => {
    const session = seedSession()
    const inputs: CompactionInput[] = []
    const captured: Message[][] = []
    const { room } = makeRoom(session, {
      inputs,
      deps: {
        promptUpdate: '<context-update>changed</context-update>',
        setMessages: (next) => captured.push(next),
        runCompaction: fakeCompaction({ status: 'compacted', compaction, persisted: true }, inputs),
      },
    })

    await room.makeRoom()

    expect(captured.at(-1)?.at(-1)).toMatchObject({
      role: 'system',
      content: '<context-update>changed</context-update>',
    })
  })

  it('compacts when the estimate reaches the trigger and marks the next request fresh once', async () => {
    const session = seedSession()
    const inputs: CompactionInput[] = []
    const events: string[] = []
    const { room } = makeRoom(session, {
      events,
      inputs,
      deps: {
        runCompaction: fakeCompaction({ status: 'compacted', compaction, persisted: true }, inputs),
      },
    })

    expect(room.takeCompactionFresh()).toBe(false)
    await room.makeRoom()

    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toMatchObject({ automatic: true, pruneBefore: 0 })
    expect(inputs[0].estimateBefore).toBeGreaterThan(budget.trigger)
    expect(events).toEqual(['snapshot', 'compacting:true', 'messages', 'compacting:false'])
    expect(session.compaction).toEqual(compaction)
    expect(room.takeCompactionFresh()).toBe(true)
    expect(room.takeCompactionFresh()).toBe(false)
  })

  it('does nothing while the estimate sits below the trigger or the run is stopped', async () => {
    const session = seedSession()
    const inputs: CompactionInput[] = []
    const events: string[] = []
    const { room } = makeRoom(session, {
      events,
      inputs,
      messages: [bigMessage('short')],
    })

    await room.makeRoom()
    expect(inputs).toHaveLength(0)
    expect(events).toEqual([])

    const aborted = new AbortController()
    aborted.abort()
    const { room: stopped } = makeRoom(seedSession(), {
      inputs,
      deps: { signal: aborted.signal },
    })

    await stopped.makeRoom()
    expect(inputs).toHaveLength(0)
  })

  it('does not repeat a summary until the history grows back by the minimum reduction', async () => {
    const session = seedSession()
    const inputs: CompactionInput[] = []
    const messages = [bigMessage()]
    const { room } = makeRoom(session, { inputs, messages })

    await room.makeRoom()
    expect(inputs).toHaveLength(1)

    await room.makeRoom()
    expect(inputs).toHaveLength(1)

    // The run appended a lot since the last attempt: the estimate is re-measured and earns a retry
    messages.push(bigMessage('y'.repeat(4000)))
    room.reestimate()

    await room.makeRoom()
    expect(inputs).toHaveLength(2)
    expect(inputs[1].estimateBefore).toBeGreaterThan(inputs[0].estimateBefore)
  })

  it('moves the prune boundary forward and replays after it moves', async () => {
    const session = seedSession()
    const userMessage = (seq: number) =>
      ({
        id: `m${seq}`,
        seq,
        role: 'user',
        content: 'hi',
        createdAt: '2026-01-01T00:00:00.000Z',
      }) as ChatMessage

    session.messages = [userMessage(1), userMessage(2), userMessage(3)]

    const inputs: CompactionInput[] = []
    const events: string[] = []
    const { room } = makeRoom(session, {
      events,
      inputs,
      deps: {
        runCompaction: fakeCompaction({ status: 'noop', reason: 'no-cut' }, inputs),
      },
    })

    await room.makeRoom()

    expect(inputs).toHaveLength(1)
    expect(readSessionPruneBefore(sessionId)).toBe(1)
    expect(events).toContain('messages')

    // The boundary only moves forward: a second look at the same history changes nothing
    const snapshots = events.filter((entry) => entry === 'snapshot').length

    await room.makeRoom()
    expect(readSessionPruneBefore(sessionId)).toBe(1)
    expect(events.filter((entry) => entry === 'snapshot')).toHaveLength(snapshots)
  })

  it('starts background compaction in the lead band without setting compacting and applies on next makeRoom', async () => {
    const session = seedSession()
    const inputs: CompactionInput[] = []
    const events: string[] = []
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const bgBudget: ContextBudget = {
      ...budget,
      trigger: 2000,
      backgroundTrigger: 500,
      minReduction: 20,
      autoEnabled: true,
    }
    const { room } = makeRoom(session, {
      events,
      inputs,
      messages: [bigMessage('x'.repeat(4000))], // ~1000 tokens: between 500 and 2000
      deps: {
        budget: bgBudget,
        runCompaction: (async (input: {
          request: () => CompactionInput | Promise<CompactionInput>
        }) => {
          inputs.push(await input.request())
          await gate

          return {
            kind: 'done' as const,
            additionalContext: [],
            result: { status: 'compacted' as const, compaction, persisted: false },
          }
        }) as ContextRoomDeps['runCompaction'],
      },
    })

    await room.makeRoom()
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toMatchObject({ persist: false, automatic: true })
    expect(events.some((event) => event.startsWith('compacting:'))).toBe(false)

    release()
    await new Promise((resolve) => setImmediate(resolve))
    await room.makeRoom()

    expect(session.compaction).toEqual(compaction)
    expect(room.takeCompactionFresh()).toBe(true)
    expect(events.some((event) => event.startsWith('compacting:'))).toBe(false)
  })

  it('reuses an in-flight background compaction when estimate crosses trigger', async () => {
    const session = seedSession()
    const inputs: CompactionInput[] = []
    const events: string[] = []
    const messages = [bigMessage('x'.repeat(4000))]
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const bgBudget: ContextBudget = {
      ...budget,
      trigger: 1500,
      backgroundTrigger: 500,
      minReduction: 20,
      autoEnabled: true,
    }
    const { room } = makeRoom(session, {
      events,
      inputs,
      messages,
      deps: {
        budget: bgBudget,
        runCompaction: (async (input: {
          request: () => CompactionInput | Promise<CompactionInput>
        }) => {
          inputs.push(await input.request())
          await gate

          return {
            kind: 'done' as const,
            additionalContext: [],
            result: { status: 'compacted' as const, compaction, persisted: false },
          }
        }) as ContextRoomDeps['runCompaction'],
      },
    })

    await room.makeRoom()
    expect(inputs).toHaveLength(1)

    messages.push(bigMessage('y'.repeat(4000)))
    room.reestimate()
    const blocked = room.makeRoom()

    await new Promise((resolve) => setImmediate(resolve))
    expect(inputs).toHaveLength(1)
    expect(events).toContain('compacting:true')

    release()
    await blocked

    expect(inputs).toHaveLength(1)
    expect(session.compaction).toEqual(compaction)
    expect(events).toContain('compacting:false')
  })

  it('drops a stale background compaction superseded by a newer compactedSeq', async () => {
    const session = seedSession()
    const inputs: CompactionInput[] = []
    const bgBudget: ContextBudget = {
      ...budget,
      trigger: 2000,
      backgroundTrigger: 500,
      minReduction: 20,
      autoEnabled: true,
    }
    const { room } = makeRoom(session, {
      inputs,
      messages: [bigMessage('x'.repeat(4000))],
      deps: {
        budget: bgBudget,
        runCompaction: fakeCompaction(
          { status: 'compacted', compaction, persisted: false },
          inputs,
        ),
      },
    })

    await room.makeRoom()
    await new Promise((resolve) => setImmediate(resolve))

    const newer = {
      ...compaction,
      compactedSeq: 5,
      segments: [{ ...compaction.segments[0], summary: 'newer', coveredSeq: 5 }],
    }
    updateSessionCompaction(sessionId, newer)

    await room.makeRoom()
    expect(readChatSession(sessionId)?.compaction?.compactedSeq).toBe(5)
    expect(session.compaction).toBeUndefined()
  })

  it('skips automatic compaction when autoEnabled is false while compactNow still runs', async () => {
    const session = seedSession()
    const inputs: CompactionInput[] = []
    const { room } = makeRoom(session, {
      inputs,
      deps: {
        budget: { ...budget, autoEnabled: false, backgroundTrigger: 0 },
        runCompaction: fakeCompaction({ status: 'compacted', compaction, persisted: true }, inputs),
      },
    })

    await room.makeRoom()
    expect(inputs).toHaveLength(0)

    const result = await room.compactNow()
    expect(result.status).toBe('compacted')
    expect(inputs).toHaveLength(1)
  })
})
