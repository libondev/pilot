import { describe, expect, it } from 'vite-plus/test'
import { parseProviderDraft } from './model-providers.js'

const draft = (extra: Record<string, unknown> = {}) => ({
  name: 'Gateway',
  baseUrl: 'https://gateway.test/v1',
  protocol: 'openai-completions',
  auth: 'api-key',
  models: [{ id: 'image-model', type: 'image' }],
  ...extra,
})

describe('parseProviderDraft', () => {
  it('keeps the image API the provider names', () => {
    expect(parseProviderDraft(draft({ imageApi: 'openrouter-chat-images' })).imageApi).toBe(
      'openrouter-chat-images',
    )
    expect(parseProviderDraft(draft({ imageApi: 'google-images' })).imageApi).toBe('google-images')
    expect(parseProviderDraft(draft({ imageApi: 'pi-image' })).imageApi).toBe('pi-image')
    expect(parseProviderDraft(draft({ imageApi: 'sd-webui' })).imageApi).toBe('sd-webui')
  })

  it('leaves the image API absent so the runtime can apply its default', () => {
    expect(parseProviderDraft(draft()).imageApi).toBeUndefined()
  })

  it('refuses an image API it has no implementation for', () => {
    expect(() => parseProviderDraft(draft({ imageApi: 'unknown-images' }))).toThrow()
  })

  it('takes an image model without token limits, even where the catalog publishes 0', () => {
    const parsed = parseProviderDraft(
      draft({
        models: [{ id: 'gpt-image-2.5-flare', type: 'image', contextWindow: 0, maxTokens: 0 }],
      }),
    )

    expect(parsed.models[0]).toEqual({ id: 'gpt-image-2.5-flare', type: 'image' })
  })

  it('still refuses a window a chat model cannot use', () => {
    expect(() =>
      parseProviderDraft(draft({ models: [{ id: 'chat', contextWindow: 0 }] })),
    ).toThrow()
  })

  it('accepts a provider that declares no model yet', () => {
    expect(parseProviderDraft(draft({ models: [] })).models).toEqual([])
  })
})

describe('defaultThinkingLevel', () => {
  const chatModel = (extra: Record<string, unknown> = {}) => ({
    models: [{ id: 'chat', thinkingLevels: ['off', 'low', 'high'], ...extra }],
  })

  it('keeps a default the model declares', () => {
    const parsed = parseProviderDraft(draft(chatModel({ defaultThinkingLevel: 'high' })))

    expect(parsed.models[0]?.defaultThinkingLevel).toBe('high')
  })

  it('drops a default the model cannot reach', () => {
    const parsed = parseProviderDraft(draft(chatModel({ defaultThinkingLevel: 'max' })))

    expect(parsed.models[0]?.defaultThinkingLevel).toBeUndefined()
  })

  it('drops a default that is not a level of the scale', () => {
    expect(
      parseProviderDraft(draft(chatModel({ defaultThinkingLevel: 'default' }))).models[0]
        ?.defaultThinkingLevel,
    ).toBeUndefined()
    expect(
      parseProviderDraft(draft(chatModel({ defaultThinkingLevel: 7 }))).models[0]
        ?.defaultThinkingLevel,
    ).toBeUndefined()
  })
})
