import type { HookHandler, HookInput } from '../../../shared/hooks/types.js'
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'

const mocks = vi.hoisted(() => ({
  addSessionUsage: vi.fn(() => true),
  text: '{"decision":"allow"}',
}))

vi.mock('../../../shared/chat/chat-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/chat/chat-store.js')>()),
  addSessionUsage: mocks.addSessionUsage,
}))

vi.mock('./model.js', () => {
  const usage = {
    input: 12,
    output: 3,
    cacheRead: 4,
    cacheWrite: 0,
    totalTokens: 19,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }
  const model = {
    id: 'gpt-5',
    name: 'gpt-5',
    api: 'openai-completions',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: false,
    contextWindow: 100_000,
    maxTokens: 4096,
  } as unknown as Model<Api>

  return {
    hookModel: async () => ({
      models: {
        streamSimple: () => {
          const message: AssistantMessage = {
            role: 'assistant',
            content: [{ type: 'text', text: mocks.text }],
            api: 'openai-completions',
            provider: 'openai',
            model: 'gpt-5',
            usage,
            stopReason: 'stop',
            timestamp: 0,
          }

          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'text_delta', delta: mocks.text }
              yield { type: 'done', message }
            },
            result: async () => message,
          }
        },
      },
      model,
      provider: {
        id: 'openai',
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        protocol: 'openai-completions',
        auth: 'api-key',
        models: [{ id: 'gpt-5' }],
      },
    }),
  }
})

import { runHookHandler } from './runner.js'

describe('hook model handlers', () => {
  const input: HookInput = {
    hook_event_name: 'PreToolUse',
    session_id: 'sess-1',
    cwd: 'C:\\work',
    tool_name: 'bash',
    tool_input: { command: 'ls' },
  }

  const handler: HookHandler = {
    type: 'prompt',
    prompt: 'Decide whether to allow: $ARGUMENTS',
  }

  it('bills a prompt handler request to the conversation it ran for', async () => {
    mocks.addSessionUsage.mockClear()

    const result = await runHookHandler(input, handler, 'user', {
      signal: new AbortController().signal,
      sessionId: 'sess-1',
      cwd: 'C:\\work',
    })

    expect(result.status).toBe('ok')
    expect(mocks.addSessionUsage).toHaveBeenCalledTimes(1)
    expect(mocks.addSessionUsage).toHaveBeenCalledWith('sess-1', {
      input: 12,
      output: 3,
      cacheRead: 4,
      cacheWrite: 0,
      model: { providerId: 'openai', modelId: 'gpt-5' },
      totalTokens: 19,
    })
  })

  it('bills nothing when the handler is tested without a conversation', async () => {
    mocks.addSessionUsage.mockClear()

    await runHookHandler(input, handler, 'user', {
      signal: new AbortController().signal,
      sessionId: '',
      cwd: 'C:\\work',
    })

    expect(mocks.addSessionUsage).not.toHaveBeenCalled()
  })
})
