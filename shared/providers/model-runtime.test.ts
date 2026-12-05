import type { ModelDefinition, ModelProvider } from './model-provider-schema.js'
import type { Api, Model } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { atEndpointPreset, createModelRuntime } from './model-runtime.js'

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
    expect(preset.samplingParamsByThinkingLevel).toBeUndefined()
  })

  it('keeps the off field on other protocols, which accept it', () => {
    const preset = atEndpointPreset(model('openai-completions', { off: 'none' }))

    expect(preset.thinkingLevelMap?.off).toBe('none')
    expect(preset.samplingParamsByThinkingLevel).toBeUndefined()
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
      [provider([{ id: 'chat-model' }, { id: 'image-model', type: 'image' }])],
      () => 'key',
    )

    expect(models.getModels('openrouter').map((entry) => entry.id)).toEqual(['chat-model'])
    expect(models.getModelsOfType('image', 'openrouter').map((entry) => entry.id)).toEqual([
      'image-model',
    ])
  })

  it('resolves the image API from the model, then the provider, then the default', () => {
    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'from-provider', type: 'image' }]),
          id: 'gateway',
          imageApi: 'openrouter-chat-images',
        },
        {
          ...provider([{ id: 'from-model', type: 'image', imageApi: 'openrouter-chat-images' }]),
          id: 'mixed',
          imageApi: 'openai-images',
        },
        // A host that happens to serve chat-shaped pictures still gets the images endpoint when
        // nothing names a protocol: the address is never read
        { ...provider([{ id: 'default', type: 'image' }]), id: 'legacy' },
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
          ...provider([{ id: 'image-model', type: 'image' }]),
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
      urls.push(String(url))

      return new Response(JSON.stringify({ data: [{ b64_json: data, media_type: 'image/png' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const models = createModelRuntime(
      [{ ...provider([{ id: 'image-model', type: 'image' }]), imageApi: 'openrouter-images' }],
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

  it('takes adaptive thinking from the Anthropic catalog', () => {
    const models = createModelRuntime(
      [
        {
          ...provider([{ id: 'claude-sonnet-4-6' }]),
          id: 'anthropic',
          name: 'Anthropic',
          baseUrl: 'https://api.anthropic.com',
          protocol: 'anthropic-messages',
        },
      ],
      () => 'key',
    )

    expect(
      (
        models.getModel('anthropic', 'claude-sonnet-4-6') as {
          compat?: { forceAdaptiveThinking?: boolean }
        }
      )?.compat?.forceAdaptiveThinking,
    ).toBe(true)
  })
})
