import type { ChatSession } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { Api, AssistantMessage, Context, Model, Models, Tool } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'
import { contextBudgetOf } from '../../shared/chat/chat-budget.js'
import { compactContext, contextMessages } from './chat-compaction.js'
import { declaredToolsOf, encodeTranscript } from './chat-transcript.js'

const transcripts = new Map<string, string | null>()

vi.mock('../../shared/chat/chat-store.js', () => ({
  readSessionTranscript: () => transcripts,
  readMessageImage: () => undefined,
  readPartImage: () => undefined,
}))

vi.mock('../../shared/chat/chat-compaction-store.js', () => ({
  updateSessionCompaction: () => true,
}))

vi.mock('./log.js', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
}))

const provider: ModelProvider = {
  id: 'openai',
  name: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1',
  protocol: 'openai-completions',
  auth: 'api-key',
  models: [{ id: 'gpt-5', contextWindow: 100_000, maxTokens: 4096 }],
}

const model = {
  id: 'gpt-5',
  name: 'gpt-5',
  api: 'openai-completions',
  provider: 'openai',
  baseUrl: provider.baseUrl,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: false,
  contextWindow: 100_000,
  maxTokens: 4096,
} as unknown as Model<Api>

const summaryReply = (text: string): AssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  api: 'openai-completions',
  provider: 'openai',
  model: 'gpt-5',
  usage: {
    input: 100,
    output: 50,
    cacheRead: 80,
    cacheWrite: 0,
    totalTokens: 150,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'stop',
  timestamp: 0,
})

describe('compactContext', () => {
  it('replays pruned tool results at the stored prune boundary to preserve prefix caching', async () => {
    transcripts.clear()
    const huge = `${'a'.repeat(4000)}MIDDLE${'z'.repeat(4000)}`
    transcripts.set(
      'm2',
      encodeTranscript([
        {
          message: {
            role: 'toolResult',
            toolCallId: 'call-1',
            toolName: 'bash',
            content: [{ type: 'text', text: huge }],
            isError: false,
            timestamp: 1,
          },
        },
        {
          message: summaryReply('done'),
        },
      ]),
    )

    const session: ChatSession = {
      id: 'sess-1',
      title: 'test',
      titleAuto: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      containerId: 'c1',
      agentId: null,
      model: { providerId: 'openai', modelId: 'gpt-5' },
      effort: 'default',
      todos: [],
      messages: [
        {
          id: 'm1',
          seq: 1,
          role: 'user',
          content: 'first turn',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'm2',
          seq: 2,
          role: 'assistant',
          content: 'done',
          createdAt: '2026-01-01T00:00:01.000Z',
        },
        {
          id: 'm3',
          seq: 3,
          role: 'user',
          content: 'second turn',
          createdAt: '2026-01-01T00:00:02.000Z',
        },
        {
          id: 'm4',
          seq: 4,
          role: 'assistant',
          content: 'latest answer',
          createdAt: '2026-01-01T00:00:03.000Z',
        },
      ],
    }

    let seenContext: Context | undefined
    const models = {
      streamSimple: (_model: Model<Api>, context: Context) => {
        seenContext = context
        const reply = summaryReply('short summary')

        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'done', message: reply }
          },
          result: async () => reply,
        }
      },
    } as unknown as Models

    const result = await compactContext({
      session,
      provider,
      models,
      model,
      systemPrompt: 'sys',
      tools: [],
      fixed: { systemPrompt: 10, tools: 0 },
      budget: contextBudgetOf(100_000, 4096),
      signal: new AbortController().signal,
      pruneBefore: 2,
      estimateBefore: 50_000,
      automatic: true,
    })

    expect(result.status).toBe('compacted')
    const toolMessage = seenContext?.messages.find((entry) => entry.role === 'toolResult')
    const text =
      toolMessage && toolMessage.role === 'toolResult' && toolMessage.content[0]?.type === 'text'
        ? toolMessage.content[0].text
        : ''

    expect(text).toContain('characters omitted to save context')
    expect(text).not.toContain('MIDDLE')
  })
})

describe('contextMessages', () => {
  it('preserves signed reasoning_details blocks on openai-completions transcripts', () => {
    transcripts.clear()
    const signature = JSON.stringify([
      { type: 'reasoning.encrypted', data: 'orsr1_payload', format: 'unknown', index: 0 },
    ])
    const openrouter: ModelProvider = {
      id: 'openrouter',
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      protocol: 'openai-completions',
      auth: 'api-key',
      models: [{ id: 'stealth/tinsel-alpha', contextWindow: 100_000, maxTokens: 4096 }],
    }

    transcripts.set(
      'm2',
      encodeTranscript([
        {
          message: {
            ...summaryReply('answer'),
            provider: 'openrouter',
            model: 'stealth/tinsel-alpha',
            content: [
              { type: 'thinking', thinking: '', thinkingSignature: signature },
              { type: 'text', text: 'answer' },
            ],
          },
        },
      ]),
    )

    const session: ChatSession = {
      id: 'sess-or',
      title: 'test',
      titleAuto: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      containerId: 'c1',
      agentId: null,
      model: { providerId: 'openrouter', modelId: 'stealth/tinsel-alpha' },
      effort: 'default',
      todos: [],
      messages: [
        {
          id: 'm1',
          seq: 1,
          role: 'user',
          content: 'hi',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'm2',
          seq: 2,
          role: 'assistant',
          content: 'answer',
          createdAt: '2026-01-01T00:00:01.000Z',
        },
      ],
    }

    const replayed = contextMessages(session, openrouter)
    const assistant = replayed.find((entry) => entry.role === 'assistant')

    expect(assistant?.role === 'assistant' ? assistant.content[0] : undefined).toEqual({
      type: 'thinking',
      thinking: '',
      thinkingSignature: signature,
    })
  })
})

describe('compaction tool snapshots', () => {
  const paintTool: Tool = {
    name: 'mcp_paint',
    description: 'Paint a shape',
    parameters: { type: 'object', properties: {} },
  }
  const searchTool: Tool = {
    name: 'mcp_search',
    description: 'Search rows',
    parameters: { type: 'object', properties: {} },
  }

  const sessionOf = (
    messages: ChatSession['messages'],
    compaction?: NonNullable<ChatSession['compaction']>,
  ): ChatSession => ({
    id: 'sess-tools',
    title: 'test',
    titleAuto: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    containerId: 'c1',
    agentId: null,
    model: { providerId: 'openai', modelId: 'gpt-5' },
    effort: 'default',
    todos: [],
    messages,
    ...(compaction ? { compaction } : {}),
  })

  const turn = (seq: number, role: 'user' | 'assistant', content: string) => ({
    id: `m${seq}`,
    seq,
    role,
    content,
    createdAt: '2026-01-01T00:00:00.000Z',
  })

  const modelsOf = (seen: Context[]) =>
    ({
      streamSimple: (_model: Model<Api>, context: Context) => {
        seen.push(context)
        const reply = summaryReply('short summary')

        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'done', message: reply }
          },
          result: async () => reply,
        }
      },
    }) as unknown as Models

  it('re-declares the tool snapshot after the summary and keeps retained declarations', () => {
    transcripts.clear()
    transcripts.set(
      'm4',
      encodeTranscript([
        { message: { role: 'system', content: '', toolsAdded: [searchTool], timestamp: 1 } },
        { message: summaryReply('latest answer') },
      ]),
    )

    const session = sessionOf(
      [
        turn(1, 'user', 'first'),
        turn(2, 'assistant', 'old answer'),
        turn(3, 'user', 'second'),
        turn(4, 'assistant', 'latest answer'),
      ],
      {
        segments: [
          {
            summary: 'early',
            coveredSeq: 2,
            createdAt: '2026-01-01T00:00:00.000Z',
            tools: [paintTool],
          },
        ],
        compactedSeq: 2,
        compactedAt: '2026-01-01T00:00:00.000Z',
        estimatedTokens: 1,
      },
    )

    const replayed = contextMessages(session, provider)

    expect(replayed[0]?.role).toBe('user')
    expect(replayed[1]).toMatchObject({ role: 'system', toolsAdded: [paintTool] })
    expect(declaredToolsOf(replayed).map((tool) => tool.name)).toEqual(['mcp_paint', 'mcp_search'])
  })

  it('stores the tools declared up to the cut in the new segment snapshot', async () => {
    transcripts.clear()
    transcripts.set(
      'm2',
      encodeTranscript([
        { message: { role: 'system', content: '', toolsAdded: [paintTool], timestamp: 1 } },
        { message: summaryReply('first answer') },
      ]),
    )

    const session = sessionOf([
      turn(1, 'user', 'first'),
      turn(2, 'assistant', 'first answer'),
      turn(3, 'user', 'second'),
      turn(4, 'assistant', 'latest answer'),
    ])
    const seen: Context[] = []

    const result = await compactContext({
      session,
      provider,
      models: modelsOf(seen),
      model,
      systemPrompt: 'sys',
      tools: [],
      fixed: { systemPrompt: 10, tools: 0 },
      budget: contextBudgetOf(100_000, 4096),
      signal: new AbortController().signal,
      pruneBefore: 0,
      estimateBefore: 90_000,
      automatic: true,
    })

    expect(result.status).toBe('compacted')

    if (result.status !== 'compacted') {
      return
    }

    expect(result.compaction.segments[0]?.tools?.map((tool) => tool.name)).toEqual(['mcp_paint'])

    const replayed = contextMessages({ ...session, compaction: result.compaction }, provider)

    expect(replayed[1]).toMatchObject({ role: 'system', toolsAdded: [paintTool] })
  })

  it('carries an existing boundary snapshot into an appended segment', async () => {
    transcripts.clear()
    transcripts.set(
      'm4',
      encodeTranscript([
        { message: { role: 'system', content: '', toolsAdded: [searchTool], timestamp: 1 } },
        { message: summaryReply('second answer') },
      ]),
    )

    const compaction: NonNullable<ChatSession['compaction']> = {
      segments: [
        {
          summary: 'early',
          coveredSeq: 2,
          createdAt: '2026-01-01T00:00:00.000Z',
          tools: [paintTool],
        },
      ],
      compactedSeq: 2,
      compactedAt: '2026-01-01T00:00:00.000Z',
      estimatedTokens: 1,
    }
    const session = sessionOf(
      [
        turn(1, 'user', 'first'),
        turn(2, 'assistant', 'old answer'),
        turn(3, 'user', 'second'),
        turn(4, 'assistant', 'second answer'),
        turn(5, 'user', 'latest'),
        turn(6, 'assistant', 'latest answer'),
      ],
      compaction,
    )
    const seen: Context[] = []

    const result = await compactContext({
      session,
      provider,
      models: modelsOf(seen),
      model,
      systemPrompt: 'sys',
      tools: [],
      fixed: { systemPrompt: 10, tools: 0 },
      budget: contextBudgetOf(100_000, 4096),
      signal: new AbortController().signal,
      pruneBefore: 0,
      estimateBefore: 90_000,
      automatic: true,
    })

    expect(result.status).toBe('compacted')

    if (result.status !== 'compacted') {
      return
    }

    expect(result.compaction.segments.at(-1)?.tools?.map((tool) => tool.name)).toEqual([
      'mcp_paint',
      'mcp_search',
    ])
    expect(seen[0]?.messages[1]).toMatchObject({ role: 'system', toolsAdded: [paintTool] })
  })
})

describe('compaction usage', () => {
  const session: ChatSession = {
    id: 'sess-usage',
    title: 'test',
    titleAuto: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    containerId: 'c1',
    agentId: null,
    model: { providerId: 'openai', modelId: 'gpt-5' },
    effort: 'default',
    todos: [],
    messages: [
      {
        id: 'm1',
        seq: 1,
        role: 'user',
        content: 'first turn',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'm2',
        seq: 2,
        role: 'assistant',
        content: 'first answer',
        createdAt: '2026-01-01T00:00:01.000Z',
      },
      {
        id: 'm3',
        seq: 3,
        role: 'user',
        content: 'second turn',
        createdAt: '2026-01-01T00:00:02.000Z',
      },
      {
        id: 'm4',
        seq: 4,
        role: 'assistant',
        content: 'latest answer',
        createdAt: '2026-01-01T00:00:03.000Z',
      },
    ],
  }

  const modelsReplying = (...replies: AssistantMessage[]) => {
    let index = 0

    return {
      streamSimple: () => {
        const reply = replies[Math.min(index, replies.length - 1)]
        index += 1

        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'done', message: reply }
          },
          result: async () => reply,
        }
      },
    } as unknown as Models
  }

  const requestInput = (models: Models, onUsage?: (requests: readonly unknown[]) => void) => ({
    session,
    provider,
    models,
    model,
    systemPrompt: 'sys',
    tools: [],
    fixed: { systemPrompt: 10, tools: 0 },
    budget: contextBudgetOf(100_000, 4096),
    signal: new AbortController().signal,
    pruneBefore: 0,
    estimateBefore: 90_000,
    automatic: true,
    ...(onUsage ? { onUsage } : {}),
  })

  it('reports every attempt, including the stricter retry after a stray tool call', async () => {
    transcripts.clear()

    const stray: AssistantMessage = {
      ...summaryReply(''),
      content: [{ type: 'toolCall', id: 'call-1', name: 'bash', arguments: {} }],
      stopReason: 'toolUse',
    }
    const reported: unknown[] = []
    const result = await compactContext(
      requestInput(modelsReplying(stray, summaryReply('short summary')), (requests) => {
        reported.push(...requests)
      }),
    )

    expect(result.status).toBe('compacted')
    expect(reported).toHaveLength(2)
    expect(reported[0]).toMatchObject({
      input: 100,
      output: 50,
      cacheRead: 80,
      model: { providerId: 'openai', modelId: 'gpt-5' },
    })
  })

  it('reports the attempt that failed, so a rejected summary is still billed', async () => {
    transcripts.clear()

    const failed: AssistantMessage = {
      ...summaryReply(''),
      content: [{ type: 'text', text: '' }],
      stopReason: 'error',
      errorMessage: 'upstream exploded',
    }
    const reported: unknown[] = []
    const result = await compactContext(
      requestInput(modelsReplying(failed), (requests) => {
        reported.push(...requests)
      }),
    )

    expect(result.status).toBe('failed')
    expect(reported).toHaveLength(1)
    expect(reported[0]).toMatchObject({ input: 100, output: 50 })
  })
})
