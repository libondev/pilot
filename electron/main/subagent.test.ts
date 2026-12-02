import type { Api, AssistantMessage, Context, Message, Model, Models } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'
import { maxSubagentToolResultChars } from './chat-prune.js'
import { runExplore } from './subagent.js'

const bigOutput = `${'a'.repeat(12_000)}MIDDLE${'z'.repeat(12_000)}`

vi.mock('./instructions.js', () => ({
  instructionFiles: () => [],
}))

vi.mock('./chat-approval.js', () => ({
  reviewToolCall: () => ({ action: 'allow', reason: 'default', scope: null, command: [] }),
}))

vi.mock('./tools/index.js', () => ({
  resolveTools: () => {
    const readTool = {
      name: 'read',
      label: 'read',
      description: 'Read a file',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({
        content: [{ type: 'text', text: bigOutput }],
        details: {},
      }),
    }

    return {
      tools: [readTool],
      deferred: [],
      guidelines: [],
      names: ['read'],
      available: new Map([['read', readTool]]),
      disabled: new Set(),
    }
  },
}))

const model = {
  id: 'gpt-5',
  name: 'gpt-5',
  api: 'openai-completions',
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: false,
  contextWindow: 200_000,
  maxTokens: 4096,
} as unknown as Model<Api>

const toolCallMessage = (id: string): AssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'toolCall', id, name: 'read', arguments: { path: 'a.ts' } }],
  api: 'openai-completions',
  provider: 'openai',
  model: model.id,
  usage: {
    input: 1000,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 1050,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'toolUse',
  timestamp: 0,
})

const finalMessage = (text: string): AssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  api: 'openai-completions',
  provider: 'openai',
  model: model.id,
  usage: {
    input: 2000,
    output: 50,
    cacheRead: 1500,
    cacheWrite: 0,
    totalTokens: 2050,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'stop',
  timestamp: 0,
})

describe('subagent prompt stability', () => {
  it('caps each tool result once on arrival and never re-trims earlier results while under budget', async () => {
    const snapshots: Message[][] = []
    let turn = 0

    const models = {
      getProvider: () => undefined,
      streamSimple: (_model: Model<Api>, context: Context) => {
        snapshots.push(structuredClone(context.messages))
        turn += 1
        const message = turn <= 3 ? toolCallMessage(`call-${turn}`) : finalMessage('All found.')

        return {
          async *[Symbol.asyncIterator]() {
            for (const block of message.content) {
              if (block.type === 'toolCall') {
                yield { type: 'toolcall_end', toolCall: block }
              }
            }

            yield { type: 'done', message }
          },
          result: async () => message,
        }
      },
    } as unknown as Models

    const result = await runExplore({
      prompt: 'find it',
      roots: [{ label: 'repo', path: '/repo' }],
      host: {
        cwd: '/repo',
        resolvePath: (path) => ({ path, note: null }),
        roots: [{ label: 'repo', path: '/repo' }],
        notify: () => undefined,
        ask: async () => ({}),
        setTodos: () => undefined,
      },
      models,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(result.text).toBe('All found.')
    expect(snapshots).toHaveLength(4)

    // Tool result from step 1 appears in step 2, 3, and 4 byte-identical (prefix cache stays intact)
    const firstResultInStep2 = snapshots[1].find((m) => m.role === 'toolResult')
    const firstResultInStep4 = snapshots[3].find((m) => m.role === 'toolResult')

    expect(firstResultInStep2).toEqual(firstResultInStep4)

    const text =
      firstResultInStep2?.role === 'toolResult' && firstResultInStep2.content[0]?.type === 'text'
        ? firstResultInStep2.content[0].text
        : ''

    expect(text).toContain('characters omitted from the middle of this output')
    expect(text).not.toContain('MIDDLE')
    expect(text.length).toBeLessThan(maxSubagentToolResultChars + 500)
  })
})
