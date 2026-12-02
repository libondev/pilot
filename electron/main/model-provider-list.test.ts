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

    expect(result).toMatchObject({ ok: false, reason: 'auth' })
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

    expect(result).toMatchObject({ ok: false, reason: 'auth' })
    expect(calls).toHaveLength(1)
  })

  it('reports the endpoint as unreachable when the request times out', async () => {
    const hanging = ((_input: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })) as unknown as typeof globalThis.fetch

    const result = await listProviderModels(openAiRequest, 'secret', hanging, 5)

    expect(result).toMatchObject({ ok: false, reason: 'timeout' })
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

    expect(result).toMatchObject({ ok: false, reason: 'timeout' })
  })

  it('refuses a body larger than a listing could be', async () => {
    const { fetch } = fetchThat(
      () => new Response('[]', { headers: { 'content-length': String(9 * 1024 * 1024) } }),
    )

    const result = await listProviderModels(openAiRequest, 'secret', fetch)

    expect(result).toMatchObject({ ok: false, reason: 'endpoint' })
  })
})
