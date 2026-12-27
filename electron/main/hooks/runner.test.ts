import type { HookHandler, HookInput } from '../../../shared/hooks/types.js'
import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'

const mocks = vi.hoisted(() => ({
  addSessionUsage: vi.fn(() => true),
  text: '{"decision":"allow"}',
  targetKind: 'chat' as 'chat' | 'decision',
  choice: 'deny' as 'allow' | 'deny' | 'ask',
  allowProbability: 0.1,
  classify: vi.fn(),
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
  const classifierModel = {
    id: 'judge-1',
    name: 'judge-1',
    type: 'classifier',
    api: 'pi-decision',
    provider: 'judge',
    baseUrl: 'https://judge.test',
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_000,
  }
  const chatProvider = {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai-completions',
    auth: 'api-key',
    models: [{ id: 'gpt-5' }],
  }
  const decisionProvider = {
    id: 'judge',
    name: 'Judge',
    baseUrl: 'https://judge.test',
    protocol: 'openai-completions',
    auth: 'api-key',
    models: [{ id: 'judge-1', roles: ['decision'] }],
  }
  const models = {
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
    getModelsOfType: (type: string) => (type === 'classifier' ? [classifierModel] : []),
    getModelOfType: (type: string, provider: string, id: string) =>
      type === 'classifier' && provider === 'judge' && id === 'judge-1'
        ? classifierModel
        : undefined,
    classify: async (_m: unknown, context: { questions: Record<string, { type: string }> }) => {
      mocks.classify(context)

      if (context.questions.decision) {
        return {
          api: 'pi-decision',
          provider: 'judge',
          model: 'judge-1',
          stopReason: 'stop',
          timestamp: 0,
          answers: {
            decision: {
              type: 'choice',
              choice: mocks.choice,
              probabilities: { allow: 0.1, deny: 0.85, ask: 0.05 },
              confidence: 0.85,
            },
          },
          usage,
        }
      }

      return {
        api: 'pi-decision',
        provider: 'judge',
        model: 'judge-1',
        stopReason: 'stop',
        timestamp: 0,
        answers: {
          allow: {
            type: 'bool',
            probability: mocks.allowProbability,
          },
        },
        usage,
      }
    },
  }

  return {
    hookModel: async () => ({
      models,
      model,
      provider: chatProvider,
    }),
    hookPromptTarget: async () =>
      mocks.targetKind === 'decision'
        ? { kind: 'decision', models, model: classifierModel, provider: decisionProvider }
        : { kind: 'chat', models, model, provider: chatProvider },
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
    mocks.targetKind = 'chat'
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
    mocks.targetKind = 'chat'
    mocks.addSessionUsage.mockClear()

    const result = await runHookHandler(input, handler, 'user', {
      signal: new AbortController().signal,
      sessionId: '',
      cwd: 'C:\\work',
    })

    expect(result.status).toBe('ok')
    expect(mocks.addSessionUsage).not.toHaveBeenCalled()
  })

  it('evaluates permission and stop prompt hooks through a decision model', async () => {
    mocks.targetKind = 'decision'
    mocks.choice = 'deny'
    mocks.allowProbability = 0.1
    mocks.addSessionUsage.mockClear()
    mocks.classify.mockClear()

    const preResult = await runHookHandler(input, handler, 'user', {
      signal: new AbortController().signal,
      sessionId: 'sess-1',
      cwd: 'C:\\work',
    })

    expect(preResult.status).toBe('ok')
    expect(preResult.output?.hookSpecificOutput?.permissionDecision).toBe('deny')
    expect(mocks.addSessionUsage).toHaveBeenCalledWith('sess-1', {
      input: 12,
      output: 3,
      cacheRead: 4,
      cacheWrite: 0,
      model: { providerId: 'judge', modelId: 'judge-1' },
      totalTokens: 19,
    })

    const stopResult = await runHookHandler(
      { hook_event_name: 'Stop', session_id: 'sess-1', cwd: 'C:\\work' },
      { type: 'prompt', prompt: 'Should the run stop?' },
      'user',
      {
        signal: new AbortController().signal,
        sessionId: 'sess-1',
        cwd: 'C:\\work',
      },
    )

    expect(stopResult.status).toBe('ok')
    expect(stopResult.output?.decision).toBe('block')
    expect(mocks.classify).toHaveBeenCalledTimes(2)
  })
})
