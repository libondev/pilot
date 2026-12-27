import { describe, expect, it } from 'vite-plus/test'
import { parseProviderDraft } from './model-providers.js'

const draft = (extra: Record<string, unknown> = {}) => ({
  name: 'Gateway',
  baseUrl: 'https://gateway.test/v1',
  protocol: 'openai-completions',
  auth: 'api-key',
  models: [{ id: 'image-model', roles: ['image'] }],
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

  it('keeps valid decision APIs on providers and models and refuses unknown values', () => {
    expect(parseProviderDraft(draft({ decisionApi: 'pi-decision' })).decisionApi).toBe(
      'pi-decision',
    )
    expect(parseProviderDraft(draft({ decisionApi: 'google-decisions' })).decisionApi).toBe(
      'google-decisions',
    )
    expect(parseProviderDraft(draft({ decisionApi: 'llama-cpp-classify' })).decisionApi).toBe(
      'llama-cpp-classify',
    )
    expect(
      parseProviderDraft(
        draft({
          models: [{ id: 'chooser', roles: ['decision'], decisionApi: 'pi-decision' }],
        }),
      ).models[0]?.decisionApi,
    ).toBe('pi-decision')
    expect(parseProviderDraft(draft()).decisionApi).toBeUndefined()
    expect(() => parseProviderDraft(draft({ decisionApi: 'unknown-decision' }))).toThrow()
  })

  it('takes an image model without token limits, even where the catalog publishes 0', () => {
    const parsed = parseProviderDraft(
      draft({
        models: [{ id: 'gpt-image-2.5-flare', roles: ['image'], contextWindow: 0, maxTokens: 0 }],
      }),
    )

    expect(parsed.models[0]).toEqual({ id: 'gpt-image-2.5-flare', roles: ['image'] })
  })

  it('stores overlapping roles in canonical order and keeps their limits', () => {
    const parsed = parseProviderDraft(
      draft({
        models: [
          {
            id: 'gemini-image',
            roles: ['image', 'chat', 'image'],
            contextWindow: 1_048_576,
            maxTokens: 65_536,
          },
        ],
      }),
    )

    expect(parsed.models[0]?.roles).toEqual(['chat', 'image'])
    expect(parsed.models[0]?.contextWindow).toBe(1_048_576)
    expect(parsed.models[0]?.maxTokens).toBe(65_536)
  })

  it('keeps thinking levels on an image model', () => {
    const parsed = parseProviderDraft(
      draft({
        models: [{ id: 'thinking-image', roles: ['image'], thinkingLevels: ['off', 'low'] }],
      }),
    )

    expect(parsed.models[0]?.thinkingLevels).toEqual(['off', 'low'])
  })

  it('omits the default chat-only role list', () => {
    expect(
      parseProviderDraft(draft({ models: [{ id: 'chat', roles: ['chat'] }] })).models[0]?.roles,
    ).toBeUndefined()
  })

  it('keeps contextWindow and omits maxTokens for a decision-only model', () => {
    const parsed = parseProviderDraft(
      draft({
        models: [{ id: 'chooser', roles: ['decision'], contextWindow: 64_000, maxTokens: 0 }],
      }),
    )

    expect(parsed.models[0]).toEqual({
      id: 'chooser',
      roles: ['decision'],
      contextWindow: 64_000,
    })
  })

  it('refuses an empty or unknown role list', () => {
    expect(() => parseProviderDraft(draft({ models: [{ id: 'm', roles: [] }] }))).toThrow()
    expect(() =>
      parseProviderDraft(draft({ models: [{ id: 'm', roles: ['transcribe'] }] })),
    ).toThrow()
  })

  it('still refuses a window a chat model cannot use', () => {
    expect(() =>
      parseProviderDraft(draft({ models: [{ id: 'chat', contextWindow: 0 }] })),
    ).toThrow()
  })

  it('accepts a provider that declares no model yet', () => {
    expect(parseProviderDraft(draft({ models: [] })).models).toEqual([])
  })

  it('keeps a website with a scheme and adds https:// to one without', () => {
    expect(parseProviderDraft(draft({ website: 'http://gateway.test' })).website).toBe(
      'http://gateway.test',
    )
    expect(parseProviderDraft(draft({ website: 'gateway.test/docs' })).website).toBe(
      'https://gateway.test/docs',
    )
  })

  it('treats a blank website as absent', () => {
    expect(parseProviderDraft(draft({ website: '   ' })).website).toBeUndefined()
    expect(parseProviderDraft(draft()).website).toBeUndefined()
  })

  it('refuses a website that is not http or https', () => {
    expect(() => parseProviderDraft(draft({ website: 'ftp://gateway.test' }))).toThrow()
    expect(() => parseProviderDraft(draft({ website: 'javascript:alert(1)' }))).toThrow()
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
