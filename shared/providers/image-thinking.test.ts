import type { ChatThinkingLevel } from '../chat/chat.js'
import type { ImageApi, ImageModel } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { googleImageThinkingConfig, openRouterChatReasoning } from './image-thinking.js'
import { setModelThinkingMeta } from './thinking-meta.js'

const imageModel = (id = 'gemini-2.5-flash-image'): ImageModel<ImageApi> =>
  ({
    id,
    name: id,
    type: 'image',
    api: 'google-images',
    provider: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    input: ['text'],
    output: ['image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }) as unknown as ImageModel<ImageApi>

const withMeta = (
  levels: readonly ChatThinkingLevel[],
  defaultLevel?: ChatThinkingLevel,
  wire?: string,
) => {
  const model = imageModel()

  setModelThinkingMeta(model, {
    levels,
    ...(defaultLevel ? { defaultLevel } : {}),
    ...(wire && defaultLevel ? { aliases: { [defaultLevel]: { wire } } } : {}),
  })

  return model
}

describe('googleImageThinkingConfig', () => {
  it('stays absent when the model declares no thinking levels', () => {
    expect(googleImageThinkingConfig(imageModel())).toBeUndefined()
  })

  it('stays absent without a declared default stop', () => {
    expect(googleImageThinkingConfig(withMeta(['off', 'low', 'high']))).toBeUndefined()
  })

  it('sends a budget for Gemini 2.5 image models', () => {
    expect(googleImageThinkingConfig(withMeta(['off', 'low', 'high'], 'high'))).toEqual({
      thinkingBudget: 24576,
    })
    expect(googleImageThinkingConfig(withMeta(['off', 'low', 'high'], 'off'))).toEqual({
      thinkingBudget: 0,
    })
    expect(googleImageThinkingConfig(withMeta(['off', 'low', 'high'], 'high', '4096'))).toEqual({
      thinkingBudget: 4096,
    })
  })

  it('sends thinkingLevel for Gemini 3 image models', () => {
    const levelModel = (
      defaultLevel?: ChatThinkingLevel,
      levels?: readonly ChatThinkingLevel[],
    ) => {
      const model = imageModel('gemini-3-pro-image-preview')

      setModelThinkingMeta(model, {
        levels: levels ?? ['off', 'low', 'high'],
        ...(defaultLevel ? { defaultLevel } : {}),
      })

      return model
    }

    expect(googleImageThinkingConfig(levelModel('high'))).toEqual({ thinkingLevel: 'HIGH' })
    expect(googleImageThinkingConfig(levelModel('off'))).toEqual({ thinkingBudget: 0 })
    expect(googleImageThinkingConfig(levelModel())).toBeUndefined()
  })

  it('honours a wire alias as a level name or budget', () => {
    const aliasedLevel = imageModel('gemini-3-pro-image-preview')

    setModelThinkingMeta(aliasedLevel, {
      levels: ['low', 'high'],
      defaultLevel: 'low',
      aliases: { low: { wire: 'minimal' } },
    })

    expect(googleImageThinkingConfig(aliasedLevel)).toEqual({ thinkingLevel: 'MINIMAL' })
  })
})

describe('openRouterChatReasoning', () => {
  it('stays absent when the model declares no thinking levels', () => {
    expect(openRouterChatReasoning(imageModel())).toBeUndefined()
  })

  it('sends the declared default as an effort', () => {
    expect(openRouterChatReasoning(withMeta(['off', 'low', 'high'], 'high'))).toEqual({
      effort: 'high',
    })
    expect(openRouterChatReasoning(withMeta(['off', 'low', 'high'], 'off'))).toEqual({
      effort: 'none',
    })
  })

  it('stays absent when no default is declared', () => {
    expect(openRouterChatReasoning(withMeta(['low', 'high']))).toBeUndefined()
  })

  it('honours a wire alias and maps max to high', () => {
    expect(openRouterChatReasoning(withMeta(['off', 'high'], 'high', 'xhigh'))).toEqual({
      effort: 'xhigh',
    })
    expect(openRouterChatReasoning(withMeta(['off', 'max'], 'max'))).toEqual({ effort: 'high' })
  })
})
