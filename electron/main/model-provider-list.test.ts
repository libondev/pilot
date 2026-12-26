import type { ModelListRequest } from '../../shared/providers/model-provider-schema.js'
import { describe, expect, it } from 'vite-plus/test'
import { listProviderModels, modelListBases, modelListUrl } from './model-provider-list.js'

const openAiRequest: ModelListRequest = {
  baseUrl: 'https://api.example.com/v1/',
  protocol: 'openai-completions',
  auth: 'api-key',
}

type FetchCall = {
  url: string
  headers: Record<string, string>
}

const fetchThat = (
  answer: (url: string, call: number) => Response,
): { fetch: typeof fetch; calls: FetchCall[] } => {
  const calls: FetchCall[] = []

  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, headers: { ...(init?.headers as Record<string, string>) } })

    return answer(url, calls.length)
  }) as typeof fetch

  return { fetch: fake, calls }
}

const modelsOf = async (result: Awaited<ReturnType<typeof listProviderModels>>) => {
  expect(result.ok).toBe(true)

  return result.ok ? result.models : []
}

describe('modelListUrl', () => {
  it('appends models to an OpenAI-compatible base without doubling the slash', () => {
    expect(modelListUrl('openai-completions', 'https://api.example.com/v1/')).toBe(
      'https://api.example.com/v1/models',
    )
  })

  it('keeps one v1 on the Anthropic route', () => {
    expect(modelListUrl('anthropic-messages', 'https://api.anthropic.com')).toContain('/v1/models')
    expect(modelListUrl('anthropic-messages', 'https://api.anthropic.com/v1')).toBe(
      'https://api.anthropic.com/v1/models?limit=1000',
    )
  })

  it('puts the Google page token in the query', () => {
    expect(
      modelListUrl('google-generative-ai', 'https://generativelanguage.googleapis.com/v1beta', {
        pageToken: 'next',
      }),
    ).toContain('pageToken=next')
  })

  it('offers the API root as the second OpenAI-compatible base', () => {
    expect(
      modelListBases('openai-completions', 'https://opencode.ai/inference/go/openai/v1'),
    ).toEqual(['https://opencode.ai/inference/go/openai/v1', 'https://opencode.ai/inference/go/v1'])
    expect(modelListBases('openai-completions', 'https://api.deepseek.com/v1')).toEqual([
      'https://api.deepseek.com/v1',
    ])
  })
})

describe('listProviderModels', () => {
  it('reads an OpenAI list, signs it with the key and drops duplicates', async () => {
    const { fetch, calls } = fetchThat(() =>
      Response.json({
        data: [{ id: 'gpt-b', name: 'GPT B' }, { id: 'gpt-a' }, { id: 'gpt-b' }],
      }),
    )

    const models = await modelsOf(await listProviderModels(openAiRequest, 'secret', fetch))

    expect(models).toEqual([{ id: 'gpt-a' }, { id: 'gpt-b', name: 'GPT B' }])
    expect(calls[0]?.url).toBe('https://api.example.com/v1/models')
    expect(calls[0]?.headers.Authorization).toBe('Bearer secret')
  })

  it('keeps an upstream price in the flat, nested and per-token shapes', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({
        data: [
          { id: 'flat', cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 0.2 } },
          {
            id: 'nested',
            cost: {
              text: {
                input: { price: 0.15, cache: { read: 0.003 } },
                output: { price: 0.6 },
              },
            },
          },
          {
            id: 'openrouter',
            pricing: {
              prompt: '0.0000025',
              completion: '0.00001',
              input_cache_read: '0.00000125',
            },
          },
        ],
      }),
    )

    const models = await modelsOf(await listProviderModels(openAiRequest, 'secret', fetch))

    expect(models).toEqual([
      { id: 'flat', cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } },
      { id: 'nested', cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 } },
      { id: 'openrouter', cost: { input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 0 } },
    ])
  })

  it('takes a price only from a cost object, never from a model field', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({ data: [{ id: 'limits', input: 1000, output: 2000 }] }),
    )

    const models = await modelsOf(await listProviderModels(openAiRequest, 'secret', fetch))

    expect(models).toEqual([{ id: 'limits' }])
  })

  it('reads the limits in each shape a listing declares them', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({
        data: [
          {
            id: 'routed',
            context_length: 200_000,
            top_provider: { context_length: 131_072, max_completion_tokens: 16_384 },
          },
          { id: 'nominal', context_length: 262_144, max_completion_tokens: 32_768 },
          { id: 'vllm', max_model_len: 65_536 },
          { id: 'catalog-shape', limit: { context: 100_000, output: 8192 } },
          { id: 'stringy', context_length: '32768' },
          { id: 'zeroed', context_length: 0, limit: { context: 0, output: -1 } },
          { id: 'plain' },
        ],
      }),
    )

    const models = await modelsOf(await listProviderModels(openAiRequest, 'secret', fetch))

    expect(models).toEqual([
      { id: 'catalog-shape', contextWindow: 100_000, maxTokens: 8192 },
      { id: 'nominal', contextWindow: 262_144, maxTokens: 32_768 },
      { id: 'plain' },
      { id: 'routed', contextWindow: 131_072, maxTokens: 16_384 },
      { id: 'stringy', contextWindow: 32_768 },
      { id: 'vllm', contextWindow: 65_536 },
      { id: 'zeroed' },
    ])
  })

  it('reads the Google token limits', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({
        models: [
          {
            name: 'models/gemini-a',
            inputTokenLimit: 1_048_576,
            outputTokenLimit: 65_536,
          },
        ],
      }),
    )

    const models = await modelsOf(
      await listProviderModels(
        {
          ...openAiRequest,
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          protocol: 'google-generative-ai',
        },
        'secret',
        fetch,
      ),
    )

    expect(models).toEqual([{ id: 'gemini-a', contextWindow: 1_048_576, maxTokens: 65_536 }])
  })

  it('lets a custom header replace the protocol one without a case clash', async () => {
    const { fetch, calls } = fetchThat(() => Response.json({ data: [] }))

    await listProviderModels(
      { ...openAiRequest, headers: { authorization: 'Token custom' } },
      'secret',
      fetch,
    )

    expect(calls[0]?.headers).toMatchObject({ authorization: 'Token custom' })
    expect(calls[0]?.headers.Authorization).toBeUndefined()
  })

  it('follows Anthropic pages and keeps the display names', async () => {
    const { fetch, calls } = fetchThat((url) =>
      Response.json(
        url.includes('after_id=claude-b')
          ? { data: [{ id: 'claude-a', display_name: 'Claude A' }], has_more: false }
          : {
              data: [{ id: 'claude-b', display_name: 'Claude B' }],
              has_more: true,
              last_id: 'claude-b',
            },
      ),
    )

    const models = await modelsOf(
      await listProviderModels(
        { ...openAiRequest, baseUrl: 'https://api.anthropic.com', protocol: 'anthropic-messages' },
        'secret',
        fetch,
      ),
    )

    expect(models).toEqual([
      { id: 'claude-a', name: 'Claude A' },
      { id: 'claude-b', name: 'Claude B' },
    ])
    expect(calls).toHaveLength(2)
    expect(calls[0]?.headers['x-api-key']).toBe('secret')
    expect(calls[0]?.headers['anthropic-version']).toBe('2023-06-01')
    expect(calls[1]?.url).toContain('after_id=claude-b')
  })

  it('follows Google pages, strips the models/ prefix and sends the key as a header', async () => {
    const { fetch, calls } = fetchThat((url) =>
      Response.json(
        url.includes('pageToken=next')
          ? { models: [{ name: 'models/gemini-a', displayName: 'Gemini A' }] }
          : {
              models: [{ name: 'models/gemini-b', displayName: 'Gemini B' }],
              nextPageToken: 'next',
            },
      ),
    )

    const models = await modelsOf(
      await listProviderModels(
        {
          ...openAiRequest,
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          protocol: 'google-generative-ai',
        },
        'secret',
        fetch,
      ),
    )

    expect(models).toEqual([
      { id: 'gemini-a', name: 'Gemini A' },
      { id: 'gemini-b', name: 'Gemini B' },
    ])
    expect(calls[0]?.headers['x-goog-api-key']).toBe('secret')
    expect(calls[1]?.url).toContain('pageToken=next')
  })

  it('reports the status and the endpoint sentence when the listing is refused', async () => {
    const { fetch } = fetchThat(
      () =>
        new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
          status: 401,
          statusText: 'Unauthorized',
        }),
    )

    const result = await listProviderModels(openAiRequest, 'wrong', fetch)

    expect(result).toMatchObject({ ok: false })
    expect(result.ok === false ? result.message : '').toContain('401 Unauthorized')
  })

  it('retries at the API root when the SDK path has no listing', async () => {
    const { fetch, calls } = fetchThat((url) =>
      url.includes('/openai/v1/models')
        ? new Response('Not Found', { status: 404, statusText: 'Not Found' })
        : Response.json({ data: [{ id: 'kimi-k3' }] }),
    )

    const models = await modelsOf(
      await listProviderModels(
        { ...openAiRequest, baseUrl: 'https://opencode.ai/inference/go/openai/v1' },
        'secret',
        fetch,
      ),
    )

    expect(calls.map((call) => call.url)).toEqual([
      'https://opencode.ai/inference/go/openai/v1/models',
      'https://opencode.ai/inference/go/v1/models',
    ])
    expect(models).toEqual([{ id: 'kimi-k3' }])
  })

  it('does not retry an auth failure on the other base', async () => {
    const { fetch, calls } = fetchThat(
      () => new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' }),
    )

    const result = await listProviderModels(
      { ...openAiRequest, baseUrl: 'https://opencode.ai/inference/go/openai/v1' },
      'wrong',
      fetch,
    )

    expect(result).toMatchObject({ ok: false })
    expect(calls).toHaveLength(1)
  })

  it('reports the endpoint as unreachable when the request times out', async () => {
    const hanging = ((_input: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })) as unknown as typeof globalThis.fetch

    const result = await listProviderModels(openAiRequest, 'secret', hanging, 5)

    expect(result).toMatchObject({ ok: false })
  })

  it('holds one deadline across pages instead of restarting it', async () => {
    const hanging = ((url: string, init?: RequestInit) =>
      url.includes('pageToken=next')
        ? new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
          })
        : Promise.resolve(
            Response.json({ models: [{ name: 'models/gemini-a' }], nextPageToken: 'next' }),
          )) as unknown as typeof globalThis.fetch

    const result = await listProviderModels(
      {
        ...openAiRequest,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        protocol: 'google-generative-ai',
      },
      'secret',
      hanging,
      50,
    )

    expect(result).toMatchObject({ ok: false })
  })

  it('refuses a body larger than a listing could be', async () => {
    const { fetch } = fetchThat(
      () => new Response('[]', { headers: { 'content-length': String(9 * 1024 * 1024) } }),
    )

    const result = await listProviderModels(openAiRequest, 'secret', fetch)

    expect(result).toMatchObject({ ok: false })
  })
})

describe('default thinking level', () => {
  it('keeps the default each gateway declares, and leaves the rest alone', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({
        data: [
          { id: 'a', reasoning: { default_effort: 'max' } },
          { id: 'b', capabilities: { reasoning: { default: { type: 'effort', value: 'high' } } } },
          { id: 'c', effort: { default_level: 'low' } },
          { id: 'd', reasoning: { mandatory: true } },
          { id: 'e' },
        ],
      }),
    )

    const models = await modelsOf(await listProviderModels(openAiRequest, 'secret', fetch))

    expect(models).toEqual([
      { id: 'a', defaultThinkingLevel: 'max' },
      { id: 'b', defaultThinkingLevel: 'high' },
      { id: 'c', defaultThinkingLevel: 'low' },
      { id: 'd' },
      { id: 'e' },
    ])
  })
})

describe('declared thinking levels', () => {
  it('carries the stops a listing declares next to the default', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({
        data: [
          {
            id: 'a',
            reasoning: {
              supported_efforts: ['max', 'high', 'medium', 'none'],
              default_effort: 'medium',
            },
          },
        ],
      }),
    )

    const models = await modelsOf(await listProviderModels(openAiRequest, 'secret', fetch))

    expect(models).toEqual([
      { id: 'a', thinkingLevels: ['off', 'medium', 'high', 'max'], defaultThinkingLevel: 'medium' },
    ])
  })

  it('drops the default of a model that says it does not think by default', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({
        data: [
          {
            id: 'opus-4.8',
            reasoning: {
              default_enabled: false,
              default_effort: 'medium',
              supported_efforts: ['low'],
            },
          },
        ],
      }),
    )

    const models = await modelsOf(await listProviderModels(openAiRequest, 'secret', fetch))

    expect(models).toEqual([{ id: 'opus-4.8', thinkingLevels: ['low'] }])
  })
})

describe('declared modalities and roles', () => {
  it('reads OpenRouter architecture modalities and explicit model types', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({
        data: [
          {
            id: 'google/gemini-decision-2',
            type: 'decision',
            architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
          },
          {
            id: 'openai/gpt-image-1',
            architecture: { input_modalities: ['text'], output_modalities: ['image'] },
          },
          {
            id: 'google/gemini-2.5-flash-image',
            architecture: {
              input_modalities: ['text', 'image'],
              output_modalities: ['text', 'image'],
            },
          },
        ],
      }),
    )

    const models = await modelsOf(await listProviderModels(openAiRequest, 'secret', fetch))

    expect(models).toEqual([
      {
        id: 'google/gemini-2.5-flash-image',
        modalities: { input: ['text', 'image'], output: ['text', 'image'] },
        roles: ['chat', 'image'],
      },
      {
        id: 'google/gemini-decision-2',
        modalities: { input: ['text', 'image'], output: ['text'] },
        roles: ['decision'],
      },
      {
        id: 'openai/gpt-image-1',
        modalities: { input: ['text'], output: ['image'] },
        roles: ['image'],
      },
    ])
  })

  it('infers Google decision and image-only roles from supportedGenerationMethods', async () => {
    const { fetch } = fetchThat(() =>
      Response.json({
        models: [
          {
            name: 'models/gemini-decision-2',
            displayName: 'Gemini Decision 2',
            inputTokenLimit: 262_144,
            outputTokenLimit: 0,
            supportedGenerationMethods: ['decide'],
          },
          {
            name: 'models/imagen-4',
            displayName: 'Imagen 4',
            supportedGenerationMethods: ['predict'],
          },
          {
            name: 'models/gemini-2.5-pro',
            displayName: 'Gemini 2.5 Pro',
            supportedGenerationMethods: ['generateContent', 'countTokens'],
          },
        ],
      }),
    )

    const models = await modelsOf(
      await listProviderModels(
        {
          ...openAiRequest,
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          protocol: 'google-generative-ai',
        },
        'secret',
        fetch,
      ),
    )

    expect(models).toEqual([
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
      {
        id: 'gemini-decision-2',
        name: 'Gemini Decision 2',
        contextWindow: 262_144,
        roles: ['decision'],
      },
      { id: 'imagen-4', name: 'Imagen 4', roles: ['image'] },
    ])
  })
})
