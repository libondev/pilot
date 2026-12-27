import type { ModelDefinition, ModelProvider } from './model-provider-schema.js'
import type { Api, Model } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import {
  atEndpointPreset,
  createModelRuntime,
  declaredDefaultThinkingLevel,
  lowestThinkingLevel,
  lowestThinkingRequest,
  preferredThinkingRequest,
  sideThinkingRequest,
} from './model-runtime.js'

const model = (api: Api, thinkingLevelMap?: Model<Api>['thinkingLevelMap']) =>
  ({
    api,
    reasoning: true,
    thinkingLevelMap,
    samplingParamsByThinkingLevel: { off: { thinking: { type: 'disabled' } } },
  }) as unknown as Model<Api>

describe('atEndpointPreset', () => {
  it('hides off on Anthropic so pi sends no thinking field', () => {
    const preset = atEndpointPreset(model('anthropic-messages', { off: 'none', low: 'low' }))

    expect(preset.thinkingLevelMap?.off).toBeNull()
    expect(preset.thinkingLevelMap?.low).toBe('low')
  })

  it('keeps the off field on other protocols, which accept it', () => {
    const preset = atEndpointPreset(model('openai-completions', { off: 'none' }))

    expect(preset.thinkingLevelMap?.off).toBe('none')
  })
})

const provider = (models: ModelDefinition[]): ModelProvider => ({
  id: 'openrouter',
  name: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  protocol: 'openai-completions',
  auth: 'api-key',
  models,
})

describe('createModelRuntime', () => {
  it('keeps an image model out of the chat list and registers it for generation', () => {
    const models = createModelRuntime(
      [provider([{ id: 'chat-model' }, { id: 'image-model', roles: ['image'] }])],
      () => 'key',
    )

    expect(models.getModels('openrouter').map((entry) => entry.id)).toEqual(['chat-model'])
    expect(models.getModelsOfType('image', 'openrouter').map((entry) => entry.id)).toEqual([
      'image-model',
    ])
  })

  it('registers a model carrying chat and image roles in both lists', () => {
    const models = createModelRuntime(
      [provider([{ id: 'multimodal', roles: ['chat', 'image'] }])],
      () => 'key',
    )

    expect(models.getModels('openrouter').map((entry) => entry.id)).toEqual(['multimodal'])
    expect(models.getModelsOfType('image', 'openrouter').map((entry) => entry.id)).toEqual([
      'multimodal',
    ])
  })

  it('registers a decision-only model as a classifier model', () => {
    const models = createModelRuntime(
      [provider([{ id: 'chooser', roles: ['decision'] }])],
      () => 'key',
    )

    expect(models.getModels('openrouter')).toEqual([])
    expect(models.getModelsOfType('image', 'openrouter')).toEqual([])
    expect(models.getModelsOfType('classifier', 'openrouter')).toMatchObject([
      {
        id: 'chooser',
        type: 'classifier',
        api: 'typesafe-system-one',
      },
    ])
  })

  it('detects classifier APIs by host/model and registers mixed chat+decision models', () => {
    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'judge', roles: ['chat', 'decision'] }]),
          id: 'typesafe',
          baseUrl: 'https://api.typesafe.ai/v1',
        },
        {
          ...provider([{ id: 'cf-judge', roles: ['decision'] }]),
          id: 'cf',
          baseUrl: 'https://api.cloudflare.com/client/v4/accounts/x/ai',
        },
      ],
      () => 'key',
    )

    expect(models.getModels('typesafe').map((entry) => entry.id)).toEqual(['judge'])
    expect(models.getModelsOfType('classifier', 'typesafe')).toMatchObject([
      { id: 'judge', api: 'typesafe-system-one' },
    ])
    expect(models.getModelsOfType('classifier', 'cf')).toMatchObject([
      { id: 'cf-judge', api: 'cloudflare-workers-ai-system-one' },
    ])
  })

  it('resolves decisionApi from model, then provider, then host/model fallback', () => {
    const models = createModelRuntime(
      [
        {
          ...provider([
            { id: 'from-provider', roles: ['decision'] },
            { id: 'from-model', roles: ['decision'], decisionApi: 'llama-cpp-classify' },
          ]),
          id: 'custom',
          baseUrl: 'https://decision.example/v1',
          decisionApi: 'pi-decision',
        },
        {
          ...provider([{ id: 'or-judge', roles: ['decision'] }]),
          id: 'openrouter',
          baseUrl: 'https://openrouter.ai/api/v1',
        },
        {
          ...provider([{ id: 'gemini-decision-1', roles: ['decision'] }]),
          id: 'google',
          protocol: 'google-generative-ai',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        },
      ],
      () => 'key',
    )

    expect(models.getModelOfType('classifier', 'custom', 'from-provider')?.api).toBe('pi-decision')
    expect(models.getModelOfType('classifier', 'custom', 'from-model')?.api).toBe(
      'llama-cpp-classify',
    )
    expect(models.getModelOfType('classifier', 'openrouter', 'or-judge')?.api).toBe(
      'typesafe-system-one',
    )
    expect(models.getModelOfType('classifier', 'google', 'gemini-decision-1')?.api).toBe(
      'google-decisions',
    )
  })

  it('registers nothing for a provider that declares no model yet', () => {
    const models = createModelRuntime([provider([])], () => 'key')

    expect(models.getModels('openrouter')).toEqual([])
  })

  it('resolves the image API from the model, then the provider, then the default', () => {
    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'from-provider', roles: ['image'] }]),
          id: 'gateway',
          imageApi: 'openrouter-chat-images',
        },
        {
          ...provider([{ id: 'from-model', roles: ['image'], imageApi: 'openrouter-chat-images' }]),
          id: 'mixed',
          imageApi: 'openai-images',
        },
        // A host that happens to serve chat-shaped pictures still gets the images endpoint when
        // nothing names a protocol: the address is never read
        { ...provider([{ id: 'default', roles: ['image'] }]), id: 'legacy' },
      ],
      () => 'key',
    )

    expect(models.getModelsOfType('image', 'gateway')[0]?.api).toBe('openrouter-chat-images')
    expect(models.getModelsOfType('image', 'mixed')[0]?.api).toBe('openrouter-chat-images')
    expect(models.getModelsOfType('image', 'legacy')[0]?.api).toBe('openai-images')
  })

  it('generates through the provider it was registered with', async () => {
    const data = Buffer.from('picture').toString('base64')
    const fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'generation-1',
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                images: [{ image_url: `data:image/png;base64,${data}` }],
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )

    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'image-model', roles: ['image'] }]),
          imageApi: 'openrouter-chat-images',
        },
      ],
      () => 'key',
    )
    const model = models.getModelsOfType('image', 'openrouter')[0]!

    const result = await models.generateImages(
      model,
      { input: [{ type: 'text', text: 'a cat' }] },
      { fetch },
    )

    expect(result.stopReason).toBe('stop')
    expect(result.output).toContainEqual({ type: 'image', data, mimeType: 'image/png' })
  })

  it('draws through OpenRouter’s own images endpoint when the provider names it', async () => {
    const data = Buffer.from('picture').toString('base64')
    const urls: string[] = []
    const fetch = async (url: string | URL | Request) => {
      urls.push(url instanceof Request ? url.url : url.toString())

      return new Response(JSON.stringify({ data: [{ b64_json: data, media_type: 'image/png' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const models = createModelRuntime(
      [{ ...provider([{ id: 'image-model', roles: ['image'] }]), imageApi: 'openrouter-images' }],
      () => 'key',
    )
    const model = models.getModelsOfType('image', 'openrouter')[0]!

    const result = await models.generateImages(
      model,
      { input: [{ type: 'text', text: 'a cat' }] },
      { fetch },
    )

    expect(urls).toEqual(['https://openrouter.ai/api/v1/images'])
    expect(result.stopReason).toBe('stop')
    expect(result.output).toContainEqual({ type: 'image', data, mimeType: 'image/png' })
  })

  it('passes the image model thinking default through OpenRouter chat images', async () => {
    const data = Buffer.from('picture').toString('base64')
    const bodies: Record<string, unknown>[] = []
    const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(
        JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>,
      )

      return new Response(
        JSON.stringify({
          id: 'generation-1',
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                images: [{ image_url: `data:image/png;base64,${data}` }],
              },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const models = createModelRuntime(
      [
        {
          ...provider([
            {
              id: 'image-model',
              roles: ['image'],
              thinkingLevels: ['off', 'low', 'high'],
              defaultThinkingLevel: 'high',
            },
          ]),
          imageApi: 'openrouter-chat-images',
        },
      ],
      () => 'key',
    )
    const model = models.getModelsOfType('image', 'openrouter')[0]!

    const result = await models.generateImages(
      model,
      { input: [{ type: 'text', text: 'a cat' }] },
      { fetch },
    )

    expect(result.stopReason).toBe('stop')
    expect(bodies[0]?.reasoning).toEqual({ effort: 'high' })
  })

  it('defaults google-generative-ai providers to google-images and draws through :generateContent', async () => {
    const data = 'iVBORw0KGgoAAAANSUhEUg'
    const urls: string[] = []
    const fetch = async (url: string | URL | Request) => {
      urls.push(url instanceof Request ? url.url : url.toString())

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'image/png', data } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const models = createModelRuntime(
      [
        {
          id: 'google',
          name: 'Google Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          protocol: 'google-generative-ai',
          auth: 'api-key',
          models: [{ id: 'gemini-2.5-flash-image', roles: ['image'] }],
        },
      ],
      () => 'key',
    )
    const model = models.getModelsOfType('image', 'google')[0]!

    expect(model.api).toBe('google-images')

    const result = await models.generateImages(
      model,
      { input: [{ type: 'text', text: 'a cat' }] },
      { fetch },
    )

    expect(urls).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent',
    ])
    expect(result.stopReason).toBe('stop')
    expect(result.output).toContainEqual({ type: 'image', data, mimeType: 'image/png' })
  })

  it('draws through pi-image when the provider names it', async () => {
    const data = 'iVBORw0KGgoAAAANSUhEUg'
    const urls: string[] = []
    const fetch = async (url: string | URL | Request) => {
      urls.push(url instanceof Request ? url.url : url.toString())

      return new Response(
        JSON.stringify({
          output: [{ type: 'image', data, mimeType: 'image/png' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'pi-image-model', roles: ['image'] }]),
          id: 'pi-backend',
          baseUrl: 'https://backend.test/v1',
          imageApi: 'pi-image',
        },
      ],
      () => 'key',
    )
    const model = models.getModelsOfType('image', 'pi-backend')[0]!

    expect(model.api).toBe('pi-image')

    const result = await models.generateImages(
      model,
      { input: [{ type: 'text', text: 'a cat' }] },
      { fetch, aspectRatio: '16:9', size: '2K' },
    )

    expect(urls).toEqual(['https://backend.test/v1/image'])
    expect(result.stopReason).toBe('stop')
    expect(result.output).toContainEqual({ type: 'image', data, mimeType: 'image/png' })
  })

  it('defaults image model input modalities to text and image so pi-image accepts reference images', async () => {
    const refData = 'iVBORw0KGgoAAAANSUhEUg'
    const outData = 'UklGRiIAAABXRUJQVlA4'
    const fetch = async () =>
      new Response(
        JSON.stringify({ output: [{ type: 'image', data: outData, mimeType: 'image/webp' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )

    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'pi-image-model', roles: ['image'] }]),
          id: 'pi-backend',
          baseUrl: 'https://backend.test/v1',
          imageApi: 'pi-image',
        },
      ],
      () => 'key',
    )
    const model = models.getModelsOfType('image', 'pi-backend')[0]!

    expect(model.input).toEqual(['text', 'image'])

    const result = await models.generateImages(
      model,
      {
        input: [
          { type: 'text', text: 'restyle this' },
          { type: 'image', data: refData, mimeType: 'image/png' },
        ],
      },
      { fetch },
    )

    expect(result.stopReason).toBe('stop')
    expect(result.output).toContainEqual({ type: 'image', data: outData, mimeType: 'image/webp' })
  })

  it('draws through sd-webui without sending the keyless placeholder token', async () => {
    const data = 'iVBORw0KGgoAAAANSUhEUg'
    const seen: { url: string; auth?: string }[] = []
    const fetch = async (url: string | URL | Request, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      seen.push({
        url: url instanceof Request ? url.url : url.toString(),
        auth: headers.authorization,
      })

      return new Response(JSON.stringify({ images: [data] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const models = createModelRuntime(
      [
        {
          id: 'sd-local',
          name: 'SD WebUI',
          baseUrl: 'http://127.0.0.1:7860',
          protocol: 'openai-completions',
          auth: 'none',
          imageApi: 'sd-webui',
          models: [{ id: 'flux1-dev.safetensors', roles: ['image'] }],
        },
      ],
      () => undefined,
    )
    const model = models.getModelsOfType('image', 'sd-local')[0]!

    const result = await models.generateImages(
      model,
      { input: [{ type: 'text', text: 'a lighthouse' }] },
      { fetch },
    )

    expect(seen).toEqual([{ url: 'http://127.0.0.1:7860/sdapi/v1/txt2img', auth: undefined }])
    expect(result.stopReason).toBe('stop')
    expect(result.output).toContainEqual({ type: 'image', data, mimeType: 'image/png' })
  })

  it('enables Anthropic cache_control for custom providers pointed at OpenRouter', () => {
    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'anthropic/claude-sonnet-4.5' }, { id: 'openai/gpt-5' }]),
          id: 'my-openrouter',
        },
      ],
      () => 'key',
    )

    const claude = models.getModel('my-openrouter', 'anthropic/claude-sonnet-4.5')
    const gpt = models.getModel('my-openrouter', 'openai/gpt-5')

    expect(
      (claude as { compat?: { cacheControlFormat?: string } })?.compat?.cacheControlFormat,
    ).toBe('anthropic')
    expect(
      (gpt as { compat?: { cacheControlFormat?: string } })?.compat?.cacheControlFormat,
    ).toBeUndefined()
  })

  it('leaves Claude models on another gateway without Anthropic cache_control', () => {
    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'anthropic/claude-sonnet-4.5' }]),
          id: 'my-gateway',
          baseUrl: 'https://openrouter.ai.example/v1',
        },
      ],
      () => 'key',
    )

    expect(
      (
        models.getModel('my-gateway', 'anthropic/claude-sonnet-4.5') as {
          compat?: { cacheControlFormat?: string }
        }
      )?.compat?.cacheControlFormat,
    ).toBeUndefined()
  })

  const anthropicRuntime = (
    model: Pick<ModelDefinition, 'id' | 'thinkingLevels' | 'thinkingLevelAliases'>,
  ) =>
    createModelRuntime(
      [
        {
          ...provider([model]),
          id: 'anthropic',
          name: 'Anthropic',
          baseUrl: 'https://api.anthropic.com',
          protocol: 'anthropic-messages',
        },
      ],
      () => 'key',
    )

  const compatOf = (models: ReturnType<typeof anthropicRuntime>, id: string) =>
    (
      models.getModel('anthropic', id) as {
        compat?: {
          forceAdaptiveThinking?: boolean
          supportsMidConvoEffort?: boolean
          supportsMidConvoSystemMessages?: boolean
          supportsMidConvoToolChanges?: boolean
          supportsStrictTools?: boolean
          supportsTemperature?: boolean
        }
      }
    )?.compat

  const offOf = (models: ReturnType<typeof anthropicRuntime>, id: string) =>
    (models.getModel('anthropic', id) as { thinkingLevelMap?: { off?: unknown } })?.thinkingLevelMap
      ?.off

  it('takes the thinking shape from the adapter’s own table', () => {
    // 4.6 and later take adaptive thinking; 4.5 still takes a token budget
    expect(
      compatOf(anthropicRuntime({ id: 'claude-sonnet-4-6' }), 'claude-sonnet-4-6'),
    ).toMatchObject({ forceAdaptiveThinking: true })
    expect(
      compatOf(anthropicRuntime({ id: 'claude-opus-4-5' }), 'claude-opus-4-5')
        ?.forceAdaptiveThinking,
    ).toBeUndefined()
  })

  it('carries every compat flag the adapter’s table declares for the model', () => {
    expect(compatOf(anthropicRuntime({ id: 'claude-opus-5-5' }), 'claude-opus-5-5')).toMatchObject({
      forceAdaptiveThinking: true,
      supportsTemperature: false,
      supportsMidConvoEffort: true,
      supportsMidConvoToolChanges: true,
    })
  })

  it('reads the adapter’s table through a gateway-prefixed model id', () => {
    const runtime = anthropicRuntime({ id: 'test/claude-sonnet-5-6' })

    expect(compatOf(runtime, 'test/claude-sonnet-5-6')).toMatchObject({
      forceAdaptiveThinking: true,
      supportsTemperature: false,
      supportsMidConvoEffort: true,
      supportsMidConvoSystemMessages: true,
      supportsMidConvoToolChanges: true,
      supportsStrictTools: true,
    })
  })

  it('matches the table across dots in a prefixed model id', () => {
    const runtime = anthropicRuntime({ id: 'test/claude-opus-5.6' })

    expect(compatOf(runtime, 'test/claude-opus-5.6')).toMatchObject({
      forceAdaptiveThinking: true,
      supportsMidConvoEffort: true,
    })
  })

  it('refuses off for a release the table says refuses it', () => {
    const declared = { thinkingLevels: ['off', 'high'] as const }

    // opus-5-5 refuses to be switched off, so the declaration is overruled
    expect(
      offOf(anthropicRuntime({ id: 'claude-opus-5-5', ...declared }), 'claude-opus-5-5'),
    ).toBeNull()
    // opus-4-6 accepts it, so the declaration stands
    expect(
      offOf(anthropicRuntime({ id: 'claude-opus-4-6', ...declared }), 'claude-opus-4-6'),
    ).toBeUndefined()
  })

  it('keeps the table’s refusal even when the row names a wire value for off', () => {
    const aliased = {
      thinkingLevels: ['off', 'high'] as const,
      thinkingLevelAliases: { off: { wire: 'none' } },
    }

    expect(
      offOf(anthropicRuntime({ id: 'claude-opus-5-5', ...aliased }), 'claude-opus-5-5'),
    ).toBeNull()
    // A release the table allows keeps the row's own wire value
    expect(
      (
        anthropicRuntime({ id: 'claude-opus-4-6', ...aliased }).getModel(
          'anthropic',
          'claude-opus-4-6',
        ) as {
          thinkingLevelMap?: { off?: unknown }
        }
      ).thinkingLevelMap?.off,
    ).toBe('none')
  })

  it('replays OpenRouter encrypted reasoning_details across rounds on openai-completions', async () => {
    const encrypted = {
      type: 'reasoning.encrypted',
      data: 'orsr1_ciphertext',
      format: 'unknown',
      index: 0,
      id: 'rs-1',
    }
    const bodies: Record<string, unknown>[] = []
    let turn = 0

    const sse = (chunks: unknown[]) =>
      new Response(
        `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )

    const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(
        JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>,
      )
      turn += 1

      if (turn === 1) {
        return sse([
          {
            id: 'chatcmpl-1',
            object: 'chat.completion.chunk',
            model: 'stealth/tinsel-alpha',
            choices: [{ index: 0, delta: { reasoning_details: [encrypted] }, finish_reason: null }],
          },
          {
            id: 'chatcmpl-1',
            object: 'chat.completion.chunk',
            model: 'stealth/tinsel-alpha',
            choices: [{ index: 0, delta: { content: 'first answer' }, finish_reason: 'stop' }],
          },
        ])
      }

      return sse([
        {
          id: 'chatcmpl-2',
          object: 'chat.completion.chunk',
          model: 'stealth/tinsel-alpha',
          choices: [{ index: 0, delta: { content: 'second answer' }, finish_reason: 'stop' }],
        },
      ])
    }

    const models = createModelRuntime(
      [provider([{ id: 'stealth/tinsel-alpha', thinkingLevels: ['low', 'high'] }])],
      () => 'key',
    )
    const model = models.getModel('openrouter', 'stealth/tinsel-alpha')!
    const first = await models
      .streamSimple(model, { messages: [{ role: 'user', content: 'hi', timestamp: 1 }] }, { fetch })
      .result()

    await models
      .streamSimple(
        model,
        {
          messages: [
            { role: 'user', content: 'hi', timestamp: 1 },
            first,
            { role: 'user', content: 'follow up', timestamp: 2 },
          ],
        },
        { fetch },
      )
      .result()

    const sentMessages = bodies[1]?.messages as Record<string, unknown>[]
    const replayedAssistant = sentMessages.find((entry) => entry.role === 'assistant')

    expect(replayedAssistant?.reasoning_details).toEqual([encrypted])
  })

  it('omits `store` on non-OpenAI openai-completions endpoints such as Gemini', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(
        JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>,
      )

      return new Response(
        `data: ${JSON.stringify({
          id: 'chatcmpl-1',
          object: 'chat.completion.chunk',
          model: 'models/gemini-4-neon',
          choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }],
        })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      )
    }

    const models = createModelRuntime(
      [
        {
          id: 'gemini',
          name: 'Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'models/gemini-4-neon' }],
        },
        {
          id: 'lookalike',
          name: 'Lookalike',
          baseUrl: 'https://api.openai.com.example/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'gpt-5' }],
        },
        {
          id: 'openai-chat',
          name: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [{ id: 'gpt-5' }],
        },
        {
          id: 'google-native',
          name: 'Google Gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          protocol: 'google-generative-ai',
          auth: 'api-key',
          models: [{ id: 'gemini-4-neon' }],
        },
      ],
      () => 'key',
    )

    const gemini = models.getModel('gemini', 'models/gemini-4-neon')!
    const lookalike = models.getModel('lookalike', 'gpt-5')!
    const openai = models.getModel('openai-chat', 'gpt-5')!
    const googleNative = models.getModel('google-native', 'gemini-4-neon')!

    expect((gemini as { compat?: { supportsStore?: boolean } }).compat?.supportsStore).toBe(false)
    expect((lookalike as { compat?: { supportsStore?: boolean } }).compat?.supportsStore).toBe(
      false,
    )
    expect(
      (openai as { compat?: { supportsStore?: boolean } }).compat?.supportsStore,
    ).toBeUndefined()
    expect(
      (googleNative as { compat?: { supportsStore?: boolean } }).compat?.supportsStore,
    ).toBeUndefined()

    await models
      .streamSimple(
        gemini,
        { messages: [{ role: 'user', content: 'hi', timestamp: 1 }] },
        { fetch },
      )
      .result()
    await models
      .streamSimple(
        openai,
        { messages: [{ role: 'user', content: 'hi', timestamp: 1 }] },
        { fetch },
      )
      .result()

    expect(bodies[0]).not.toHaveProperty('store')
    expect(bodies[1]?.store).toBe(false)
  })
})

describe('lowestThinkingLevel', () => {
  const runtime = (
    levels?: readonly ('off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max')[],
  ) => {
    const providers = [
      {
        id: 'p',
        name: 'P',
        baseUrl: 'https://p.test/v1',
        protocol: 'openai-completions' as const,
        auth: 'api-key' as const,
        models: [{ id: 'm', ...(levels ? { thinkingLevels: levels } : {}) }],
      },
    ]
    const models = createModelRuntime(providers, () => 'key')

    return models.getModel('p', 'm')!
  }

  it('takes the cheapest declared stop beyond off', () => {
    expect(lowestThinkingLevel(runtime(['off', 'low', 'high', 'max']))).toBe('low')
    expect(lowestThinkingLevel(runtime(['off', 'medium', 'high']))).toBe('medium')
    expect(lowestThinkingLevel(runtime(['high', 'max']))).toBe('high')
  })

  it('answers nothing when the model declared no stop, rather than guessing low', () => {
    expect(lowestThinkingLevel(runtime())).toBeUndefined()
  })
})

describe('declaredDefaultThinkingLevel', () => {
  it('returns the default thinking level saved on the model, or undefined when absent', () => {
    const models = createModelRuntime(
      [
        {
          id: 'p',
          name: 'P',
          baseUrl: 'https://p.test/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [
            { id: 'with-default', thinkingLevels: ['low', 'high'], defaultThinkingLevel: 'high' },
            { id: 'without-default', thinkingLevels: ['low', 'high'] },
          ],
        },
      ],
      () => 'key',
    )

    expect(declaredDefaultThinkingLevel(models.getModel('p', 'with-default')!)).toBe('high')
    expect(declaredDefaultThinkingLevel(models.getModel('p', 'without-default')!)).toBeUndefined()
  })
})

describe('thinking request strategies', () => {
  const dashscope = (models: ModelDefinition[]) =>
    createModelRuntime(
      [
        {
          id: 'dashscope',
          name: 'DashScope',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models,
        },
      ],
      () => 'key',
    )

  it('preferredThinkingRequest resolves explicit effort, then model default, then endpoint preset', () => {
    const models = dashscope([
      {
        id: 'with-default',
        thinkingLevels: ['off', 'low', 'high', 'max'],
        defaultThinkingLevel: 'high',
      },
      { id: 'no-default', thinkingLevels: ['off', 'low', 'high'] },
    ])
    const withDefault = models.getModel('dashscope', 'with-default')!
    const noDefault = models.getModel('dashscope', 'no-default')!

    expect((withDefault as { compat?: { thinkingFormat?: string } }).compat?.thinkingFormat).toBe(
      'qwen',
    )

    const explicit = preferredThinkingRequest(withDefault, 'max')
    expect(explicit.reasoning).toBe('max')

    const explicitOff = preferredThinkingRequest(withDefault, 'off')
    expect(explicitOff.reasoning).toBeUndefined()

    const fromDefault = preferredThinkingRequest(withDefault, 'default')
    expect(fromDefault.reasoning).toBe('high')

    const preset = preferredThinkingRequest(noDefault)
    expect(preset.reasoning).toBeUndefined()
  })

  it('lowestThinkingRequest resolves override, then lowest non-off stop, then endpoint preset', () => {
    const models = dashscope([
      { id: 'tiered', thinkingLevels: ['off', 'high', 'max'], defaultThinkingLevel: 'max' },
      { id: 'plain' },
    ])
    const tiered = models.getModel('dashscope', 'tiered')!
    const plain = models.getModel('dashscope', 'plain')!

    const overridden = lowestThinkingRequest(tiered, 'max')
    expect(overridden.reasoning).toBe('max')

    const cheapest = lowestThinkingRequest(tiered)
    expect(cheapest.reasoning).toBe('high')

    const preset = lowestThinkingRequest(plain)
    expect(preset.reasoning).toBeUndefined()
  })

  it('sideThinkingRequest clamps a configured level to the model and stays undefined when unset', () => {
    const models = dashscope([
      { id: 'tiered', thinkingLevels: ['low', 'high'], defaultThinkingLevel: 'low' },
      { id: 'switchable', thinkingLevels: ['off', 'low', 'high'] },
      { id: 'plain' },
    ])
    const tiered = models.getModel('dashscope', 'tiered')!
    const switchable = models.getModel('dashscope', 'switchable')!
    const plain = models.getModel('dashscope', 'plain')!

    expect(sideThinkingRequest(tiered)).toBeUndefined()
    expect(sideThinkingRequest(tiered, 'high')?.reasoning).toBe('high')
    expect(sideThinkingRequest(tiered, 'max')?.reasoning).toBe('high')
    expect(sideThinkingRequest(tiered, 'off')?.reasoning).toBe('low')
    expect(sideThinkingRequest(switchable, 'off')?.reasoning).toBeUndefined()
    expect(sideThinkingRequest(plain, 'high')?.reasoning).toBeUndefined()
  })
})
