import type { Api, AssistantMessage, Context, Model, Models } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { createModelRuntime } from '../../shared/providers/model-runtime.js'
import { runAdvisor } from './advisor.js'

const reply = (
  text: string,
  stopReason: AssistantMessage['stopReason'] = 'stop',
): AssistantMessage => ({
  role: 'assistant',
  content: text ? [{ type: 'text', text }] : [],
  api: 'openai-completions',
  provider: 'gemini',
  model: 'models/gemini-4-neon',
  usage: {
    input: 100,
    output: text ? 20 : 2000,
    reasoning: text ? 0 : 2000,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: text ? 120 : 2100,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason,
  timestamp: 0,
})

const streamOf = (message: AssistantMessage) => ({
  async *[Symbol.asyncIterator]() {
    yield { type: 'done' as const, message }
  },
  result: async () => message,
})

describe('runAdvisor', () => {
  it('sends only the question, without any conversation history', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'gemini',
          name: 'Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'models/gemini-4-neon', contextWindow: 1_048_576, maxTokens: 65_536 }],
        },
      ],
      () => 'test-key',
    )
    const gemini = runtime.getModel('gemini', 'models/gemini-4-neon')!
    let sent: Context | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (_requestModel: Model<Api>, context: Context) => {
        sent = context

        return streamOf(reply('Answer.'))
      },
    } as unknown as Models

    await runAdvisor({
      question: 'Any hidden pitfall?',
      roots: [],
      models,
      model: gemini,
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(sent?.messages).toHaveLength(1)
    expect(sent?.messages[0]).toMatchObject({
      role: 'user',
      content: 'Any hidden pitfall?',
    })
    expect(sent?.systemPrompt).toContain('no conversation history')
  })

  it('leaves maxTokens uncapped and omits reasoning when the model declares no thinking levels', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'gemini',
          name: 'Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'models/gemini-4-neon', contextWindow: 1_048_576, maxTokens: 65_536 }],
        },
      ],
      () => 'test-key',
    )
    const gemini = runtime.getModel('gemini', 'models/gemini-4-neon')!
    let sentOptions: { maxTokens?: number; reasoning?: string } | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        _requestModel: Model<Api>,
        _context: Context,
        options?: { maxTokens?: number; reasoning?: string },
      ) => {
        sentOptions = options

        return streamOf(reply('Keep the guard on max-width.'))
      },
    } as unknown as Models

    const result = await runAdvisor({
      question: 'Any hidden pitfall?',
      roots: [],
      models,
      model: gemini,
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(result.text).toBe('Keep the guard on max-width.')
    expect(result.requests).toEqual([
      {
        input: 100,
        cacheRead: 0,
        cacheWrite: 0,
        output: 20,
        model: { providerId: 'gemini', modelId: 'models/gemini-4-neon' },
        totalTokens: 120,
      },
    ])
    expect(sentOptions?.maxTokens).toBeUndefined()
    expect(sentOptions?.reasoning).toBeUndefined()
  })

  it('uses the endpoint preset rather than downgrading to low when no default level is set', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'dashscope',
          name: 'DashScope',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [
            {
              id: 'qwen3-coder',
              contextWindow: 128_000,
              maxTokens: 16_384,
              thinkingLevels: ['off', 'low', 'high', 'max'],
            },
          ],
        },
      ],
      () => 'test-key',
    )
    const qwen = runtime.getModel('dashscope', 'qwen3-coder')!
    let sentModel: Model<Api> | undefined
    let sentReasoning: string | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        requestModel: Model<Api>,
        _context: Context,
        options?: { reasoning?: string },
      ) => {
        sentModel = requestModel
        sentReasoning = options?.reasoning

        return streamOf(reply('Use endpoint preset.'))
      },
    } as unknown as Models

    await runAdvisor({
      question: 'Check?',
      roots: [],
      models,
      model: qwen,
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(sentReasoning).toBeUndefined()
    expect((sentModel as { compat?: { thinkingFormat?: string } })?.compat?.thinkingFormat).toBe(
      'qwen',
    )
  })

  it('uses the model defaultThinkingLevel and keeps the model compat', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'dashscope',
          name: 'DashScope',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [
            {
              id: 'qwen3-coder',
              contextWindow: 128_000,
              maxTokens: 16_384,
              thinkingLevels: ['off', 'low', 'high', 'max'],
              defaultThinkingLevel: 'high',
            },
          ],
        },
      ],
      () => 'test-key',
    )
    const qwen = runtime.getModel('dashscope', 'qwen3-coder')!
    let sentModel: Model<Api> | undefined
    let sentReasoning: string | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        requestModel: Model<Api>,
        _context: Context,
        options?: { reasoning?: string },
      ) => {
        sentModel = requestModel
        sentReasoning = options?.reasoning

        return streamOf(reply('Use high.'))
      },
    } as unknown as Models

    await runAdvisor({
      question: 'Check?',
      roots: [],
      models,
      model: qwen,
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(sentReasoning).toBe('high')
    expect((sentModel as { compat?: { thinkingFormat?: string } })?.compat?.thinkingFormat).toBe(
      'qwen',
    )
  })

  it('prefers an explicit saved effort over defaultThinkingLevel', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'dashscope',
          name: 'DashScope',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [
            {
              id: 'qwen3-coder',
              contextWindow: 128_000,
              maxTokens: 16_384,
              thinkingLevels: ['off', 'low', 'high', 'max'],
              defaultThinkingLevel: 'high',
            },
          ],
        },
      ],
      () => 'test-key',
    )
    const qwen = runtime.getModel('dashscope', 'qwen3-coder')!
    let sentModel: Model<Api> | undefined
    let sentReasoning: string | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        requestModel: Model<Api>,
        _context: Context,
        options?: { reasoning?: string },
      ) => {
        sentModel = requestModel
        sentReasoning = options?.reasoning

        return streamOf(reply('Use max.'))
      },
    } as unknown as Models

    await runAdvisor({
      question: 'Check?',
      roots: [],
      models,
      model: qwen,
      effort: 'max',
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(sentReasoning).toBe('max')
    expect((sentModel as { compat?: { thinkingFormat?: string } })?.compat?.thinkingFormat).toBe(
      'qwen',
    )
  })

  it('prefers a configured level over the session effort and clamps it to the model', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'dashscope',
          name: 'DashScope',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [
            {
              id: 'qwen3-coder',
              contextWindow: 128_000,
              maxTokens: 16_384,
              thinkingLevels: ['off', 'low', 'high'],
            },
          ],
        },
      ],
      () => 'test-key',
    )
    const qwen = runtime.getModel('dashscope', 'qwen3-coder')!
    let sentReasoning: string | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        _requestModel: Model<Api>,
        _context: Context,
        options?: { reasoning?: string },
      ) => {
        sentReasoning = options?.reasoning

        return streamOf(reply('Use high.'))
      },
    } as unknown as Models

    await runAdvisor({
      question: 'Check?',
      roots: [],
      models,
      model: qwen,
      effort: 'max',
      sessionEffort: 'low',
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(sentReasoning).toBe('high')
  })

  it('inherits the session effort when no advisor level is configured', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'dashscope',
          name: 'DashScope',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [
            {
              id: 'qwen3-coder',
              contextWindow: 128_000,
              maxTokens: 16_384,
              thinkingLevels: ['off', 'low', 'high', 'max'],
            },
          ],
        },
      ],
      () => 'test-key',
    )
    const qwen = runtime.getModel('dashscope', 'qwen3-coder')!
    let sentReasoning: string | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        _requestModel: Model<Api>,
        _context: Context,
        options?: { reasoning?: string },
      ) => {
        sentReasoning = options?.reasoning

        return streamOf(reply('Use max.'))
      },
    } as unknown as Models

    await runAdvisor({
      question: 'Check?',
      roots: [],
      models,
      model: qwen,
      sessionEffort: 'max',
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(sentReasoning).toBe('max')
  })

  it('retries once with a wrap-up reminder when the first reply hits length with no text', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'gemini',
          name: 'Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'models/gemini-4-neon', contextWindow: 1_048_576, maxTokens: 65_536 }],
        },
      ],
      () => 'test-key',
    )
    const gemini = runtime.getModel('gemini', 'models/gemini-4-neon')!
    const seenContexts: Context[] = []
    let attempt = 0

    const models = {
      getProvider: () => undefined,
      streamSimple: (_requestModel: Model<Api>, context: Context) => {
        seenContexts.push(context)
        attempt += 1

        return attempt === 1
          ? streamOf(reply('', 'length'))
          : streamOf(reply('Clamp width against availableWidth before storing.'))
      },
    } as unknown as Models

    const result = await runAdvisor({
      question: 'Any pitfall?',
      roots: [],
      models,
      model: gemini,
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(attempt).toBe(2)
    expect(result.text).toBe('Clamp width against availableWidth before storing.')
    expect(result.requests).toHaveLength(2)
    expect(result.requests[0]).toMatchObject({ input: 100, output: 2000, totalTokens: 2100 })
    expect(result.requests[1]).toMatchObject({ input: 100, output: 20, totalTokens: 120 })
    expect(
      result.requests.every((request) => request.model?.modelId === 'models/gemini-4-neon'),
    ).toBe(true)
    const retryLast = seenContexts[1]?.messages.at(-1)
    expect(
      retryLast?.role === 'user' && typeof retryLast.content === 'string' ? retryLast.content : '',
    ).toContain('output token limit')
  })

  it('reports hitting the output token limit if both attempts return no text', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'gemini',
          name: 'Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'models/gemini-4-neon', contextWindow: 1_048_576, maxTokens: 65_536 }],
        },
      ],
      () => 'test-key',
    )
    const gemini = runtime.getModel('gemini', 'models/gemini-4-neon')!
    let attempts = 0

    const models = {
      getProvider: () => undefined,
      streamSimple: () => {
        attempts += 1

        return streamOf(reply('', 'length'))
      },
    } as unknown as Models

    const result = await runAdvisor({
      question: 'Any pitfall?',
      roots: [],
      models,
      model: gemini,
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(attempts).toBe(2)
    expect(result.text).toBe(
      'The advisor hit the model output token limit before producing guidance.',
    )
  })

  it('returns an answer longer than 4000 characters intact', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'gemini',
          name: 'Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'models/gemini-4-neon', contextWindow: 1_048_576, maxTokens: 65_536 }],
        },
      ],
      () => 'test-key',
    )
    const gemini = runtime.getModel('gemini', 'models/gemini-4-neon')!
    const answer = `${'a'.repeat(4500)}TAIL-MARKER`
    const models = {
      getProvider: () => undefined,
      streamSimple: () => streamOf(reply(answer)),
    } as unknown as Models

    const result = await runAdvisor({
      question: 'Any hidden pitfall?',
      roots: [],
      models,
      model: gemini,
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(result.text).toBe(answer)
  })

  it('keeps the token-limit note on an answer longer than 4000 characters', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'gemini',
          name: 'Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'models/gemini-4-neon', contextWindow: 1_048_576, maxTokens: 65_536 }],
        },
      ],
      () => 'test-key',
    )
    const gemini = runtime.getModel('gemini', 'models/gemini-4-neon')!
    const answer = `${'b'.repeat(4500)}TAIL-MARKER`
    const models = {
      getProvider: () => undefined,
      streamSimple: () => streamOf(reply(answer, 'length')),
    } as unknown as Models

    const result = await runAdvisor({
      question: 'Any hidden pitfall?',
      roots: [],
      models,
      model: gemini,
      sessionId: 'session-1',
      signal: new AbortController().signal,
    })

    expect(result.text).toBe(`${answer}\n\n[output truncated at token limit]`)
  })
})
