import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { projectCatalog } from '../../shared/providers/model-catalog.js'
import {
  lookupModelCost,
  lookupModelLimits,
  lookupModelModalities,
  setModelCatalogForTest,
} from './model-limits.js'

/** The figures several unrelated models happen to be published with. */
const shared = { context: 131_072, output: 32_768 }

const payload = projectCatalog({
  gateway: {
    models: {
      'glm-4.6v-flash': { limit: shared, modalities: { input: ['text'], output: ['text'] } },
      // Same window and budget, a picture model: sharing a key must not lend it to the other one
      'qwen3.5-397b': { limit: shared, modalities: { input: ['text'], output: ['image'] } },
      'priced-low': { limit: shared, cost: { input: 1 } },
      'priced-high': { limit: shared, cost: { input: 2 } },
    },
  },
})

beforeEach(() => {
  setModelCatalogForTest(payload)
})

describe('lookupModelModalities', () => {
  it('answers a model with the modalities its own listing published', async () => {
    expect(await lookupModelModalities('glm-4.6v-flash')).toEqual({
      input: ['text'],
      output: ['text'],
    })
    expect(await lookupModelModalities('qwen3.5-397b')).toEqual({
      input: ['text'],
      output: ['image'],
    })
  })

  it('answers nothing for a model the catalog lists without modalities', async () => {
    expect(await lookupModelModalities('priced-low')).toBeUndefined()
  })
})

describe('lookupModelLimits', () => {
  it('still resolves the figures the two models share', async () => {
    expect(await lookupModelLimits('glm-4.6v-flash')).toEqual({
      contextWindow: shared.context,
      maxTokens: shared.output,
    })
  })
})

describe('lookupModelCost', () => {
  it('keeps one model’s price off another model’s listing', async () => {
    expect(await lookupModelCost('priced-low')).toEqual({
      input: 1,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    })
    expect(await lookupModelCost('priced-high')).toEqual({
      input: 2,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    })
  })
})
