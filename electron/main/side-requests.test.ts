import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { Api, AssistantMessage, Model, Models } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { runAdvisor } from './advisor.js'
import { suggestReplies } from './chat-suggestions.js'
import { suggestChatTitle } from './chat-title.js'

const provider: ModelProvider = {
  id: 'anthropic',
  name: 'Anthropic',
  baseUrl: 'https://api.anthropic.com',
  protocol: 'anthropic-messages',
  auth: 'api-key',
  models: [{ id: 'claude-sonnet-4-5', contextWindow: 200_000, maxTokens: 4096 }],
}

const model = {
  id: 'claude-sonnet-4-5',
  name: 'Claude Sonnet 4.5',
  api: 'anthropic-messages',
  provider: 'anthropic',
  baseUrl: provider.baseUrl,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: true,
  contextWindow: 200_000,
  maxTokens: 4096,
} as unknown as Model<Api>

const reply = (text: string): AssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  api: 'anthropic-messages',
  provider: 'anthropic',
  model: model.id,
  usage: {
    input: 10,
    output: 10,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 20,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'stop',
  timestamp: 0,
})

describe('side request sessionId isolation', () => {
  it('uses an isolated sessionId for follow-up suggestions', async () => {
    let seenSessionId: string | undefined
    const models = {
      completeSimple: async (
        _model: Model<Api>,
        _context: unknown,
        options?: { sessionId?: string },
      ) => {
        seenSessionId = options?.sessionId

        return reply('[{"label": "Next", "text": "Do the next step"}]')
      },
    } as unknown as Models

    const { items, requests } = await suggestReplies({
      prompt: 'hi',
      answer: 'hello',
      models,
      model,
      provider,
      sessionId: 'main-session-1',
    })

    expect(items).toHaveLength(1)
    expect(requests).toEqual([
      {
        input: 10,
        cacheRead: 0,
        cacheWrite: 0,
        output: 10,
        model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
        totalTokens: 20,
      },
    ])
    expect(seenSessionId).toBeTruthy()
    expect(seenSessionId).not.toBe('main-session-1')
  })

  it('returns the title request usage for session-level billing', async () => {
    const completeSimple = async () => reply('Fix login')
    const models = { completeSimple } as unknown as Models

    const result = await suggestChatTitle({
      prompt: 'fix the login redirect',
      models,
      model,
      provider,
    })

    expect(result.title).toBe('Fix login')
    expect(result.requests).toEqual([
      {
        input: 10,
        cacheRead: 0,
        cacheWrite: 0,
        output: 10,
        model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
        totalTokens: 20,
      },
    ])
  })

  it('scopes advisor sessionId apart from the main conversation while keeping it stable per session', async () => {
    const seen: (string | undefined)[] = []
    const models = {
      getProvider: () => undefined,
      streamSimple: (_model: Model<Api>, _context: unknown, options?: { sessionId?: string }) => {
        seen.push(options?.sessionId)
        const message = reply('Ship it.')

        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'done', message }
          },
          result: async () => message,
        }
      },
    } as unknown as Models

    for (let call = 0; call < 2; call += 1) {
      await runAdvisor({
        question: 'Looks good?',
        transcript: [{ role: 'user', content: 'check this', timestamp: 1 }],
        turns: 0,
        roots: [],
        models,
        model,
        sessionId: 'main-session-1',
        signal: new AbortController().signal,
      })
    }

    expect(seen).toEqual(['main-session-1:advisor', 'main-session-1:advisor'])
    expect(seen[0]).not.toBe('main-session-1')
  })
})
