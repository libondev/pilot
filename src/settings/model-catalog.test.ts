import payload from 'virtual:model-catalog'
import { describe, expect, it } from 'vite-plus/test'
import {
  catalogOf,
  noCatalogRef,
  type ModelCatalogPayload,
} from '../../shared/providers/model-catalog.js'
import {
  defaultModelContextWindow,
  defaultModelMaxTokens,
} from '../../shared/providers/model-provider-schema.js'

describe('the shipped catalog', () => {
  it('carries no non-positive limit', () => {
    for (const [context, output] of payload.l) {
      expect(context === noCatalogRef || context > 0).toBe(true)
      expect(output === noCatalogRef || output > 0).toBe(true)
    }
  })

  it('reads a model the catalog publishes no window for as one that has the default', () => {
    const catalog = catalogOf(payload)
    const entry = Object.values(catalog.providers)
      .flatMap((provider) => Object.values(provider.models))
      .find((model) => model.context === undefined)

    // models.dev writes 0 for a picture model's window; carrying that through would put a
    // non-positive limit in the form, which the save rejects.
    expect(entry).toBeDefined()
    expect(entry?.context ?? defaultModelContextWindow).toBe(128_000)
    expect(entry?.output ?? defaultModelMaxTokens).toBe(8_192)
  })

  it('expands a payload back into listings a lookup can read', () => {
    const sample: ModelCatalogPayload = {
      n: ['Claude Sonnet 4.5'],
      i: ['claude-sonnet-4-5'],
      l: [[200_000, 64_000]],
      c: [[3, 15, 0.3, 3.75]],
      m: [[['text', 'image'], ['text']]],
      p: [['anthropic', 'https://api.anthropic.com', [0, 0, 0, 0, 0]]],
    }

    expect(catalogOf(sample)).toEqual({
      providers: {
        anthropic: {
          api: 'https://api.anthropic.com',
          models: {
            'claude-sonnet-4-5': {
              name: 'Claude Sonnet 4.5',
              context: 200_000,
              output: 64_000,
              cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
              modalities: { input: ['text', 'image'], output: ['text'] },
            },
          },
        },
      },
    })
  })

  it('leaves a figure the catalog omits for the caller to default', () => {
    const sample: ModelCatalogPayload = {
      n: [],
      i: ['generated-image'],
      l: [[noCatalogRef, noCatalogRef]],
      c: [],
      m: [],
      p: [['gateway', '', [0, noCatalogRef, 0, noCatalogRef, noCatalogRef]]],
    }
    const [entry] = Object.values(catalogOf(sample).providers.gateway.models)

    expect(entry).toEqual({})
    expect(entry.context ?? defaultModelContextWindow).toBe(128_000)
    expect(entry.output ?? defaultModelMaxTokens).toBe(8_192)
  })

  it('keeps one provider whose endpoint the catalog omits readable by id alone', () => {
    const sample: ModelCatalogPayload = {
      n: [],
      i: ['m'],
      l: [[1, 2]],
      c: [],
      m: [],
      p: [['local', '', [0, noCatalogRef, 0, noCatalogRef, noCatalogRef]]],
    }

    expect(catalogOf(sample).providers.local).toEqual({ models: { m: { context: 1, output: 2 } } })
  })
})
