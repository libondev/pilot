import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { compileCatalog } from '../../shared/providers/model-catalog.js'
import { lookupModelMeta, setModelCatalogForTest } from './model-limits.js'

const shared = { context: 131_072, output: 32_768 }

const payload = compileCatalog({
  gateway: {
    models: {
      'glm-4.6v-flash': { limit: shared, modalities: { input: ['text'], output: ['text'] } },
      'qwen3.5-397b': {
        limit: shared,
        modalities: { input: ['text', 'image'], output: ['image'] },
      },
      'priced-low': { limit: shared, cost: { input: 1 } },
      'priced-high': { limit: shared, cost: { input: 2 } },
    },
  },
})!

beforeEach(() => {
  setModelCatalogForTest(payload)
})

describe('lookupModelMeta', () => {
  it('returns each model’s modalities and limits without cross-model leakage', async () => {
    expect(await lookupModelMeta('glm-4.6v-flash')).toEqual({
      context: shared.context,
      output: shared.output,
      modalities: { input: ['text'], output: ['text'] },
    })
    expect(await lookupModelMeta('qwen3.5-397b')).toEqual({
      context: shared.context,
      output: shared.output,
      modalities: { input: ['text', 'image'], output: ['image'] },
    })
  })

  it('keeps each model’s price separate', async () => {
    expect((await lookupModelMeta('priced-low'))?.cost).toEqual({
      input: 1,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    })
    expect((await lookupModelMeta('priced-high'))?.cost).toEqual({
      input: 2,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    })
  })
})
