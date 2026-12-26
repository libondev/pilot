import { describe, expect, it } from 'vite-plus/test'
import {
  catalogProviderHintOf,
  catalogRolesOf,
  compileCatalog,
  isCatalogPayload,
  lookupCatalogEntry,
  type PublishedCatalog,
} from './model-catalog.js'

const published: PublishedCatalog = {
  first: {
    api: 'https://first.test/v1',
    models: {
      'shared-rate': { limit: { context: 2000, output: 0 }, cost: { input: 1 } },
    },
  },
  second: {
    models: {
      'shared-rate': { limit: { context: 4000, output: 512 }, cost: { input: 2 } },
    },
  },
}

describe('compileCatalog', () => {
  it('compiles valid catalogs into an O(1) lookup payload', () => {
    const payload = compileCatalog(published)

    expect(payload).toBeDefined()
    expect(isCatalogPayload(payload)).toBe(true)
    expect(payload?.hosts['first.test']).toBe('first')
    expect(lookupCatalogEntry(payload!, 'shared-rate')).toEqual({
      context: 2000,
      cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    })
  })

  it('applies provider-specific overrides by providerId or baseUrl host', () => {
    const payload = compileCatalog(published)!

    expect(lookupCatalogEntry(payload, 'shared-rate', { providerId: 'second' })).toEqual({
      context: 4000,
      output: 512,
      cost: { input: 2, output: 0, cacheRead: 0, cacheWrite: 0 },
    })
    expect(
      lookupCatalogEntry(payload, 'shared-rate', { baseUrl: 'https://first.test/v1' }),
    ).toEqual({
      context: 2000,
      cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    })
  })

  it('skips malformed entries individually instead of discarding the whole catalog', () => {
    const payload = compileCatalog({
      broken: { models: { bad: { name: 42 }, good: { name: 'Good', limit: { context: 8192 } } } },
    })!

    expect(lookupCatalogEntry(payload, 'bad')).toBeUndefined()
    expect(lookupCatalogEntry(payload, 'good')).toEqual({ name: 'Good', context: 8192 })
  })

  it('returns undefined when no valid models can be compiled', () => {
    expect(compileCatalog({ p: { models: { m: { name: 42 } } } })).toBeUndefined()
    expect(compileCatalog({ p: { models: { m: { limit: { context: '1000' } } } } })).toBeUndefined()
    expect(compileCatalog({ p: { models: { m: { cost: { input: '1' } } } } })).toBeUndefined()
    expect(
      compileCatalog({ p: { models: { m: { modalities: { input: ['text'] } } } } }),
    ).toBeUndefined()
    expect(compileCatalog({ p: {} })).toBeUndefined()
    expect(compileCatalog([])).toBeUndefined()
    expect(compileCatalog(null)).toBeUndefined()
  })

  it('treats zero limits as absent and resolves unprefixed or loosely spelled ids', () => {
    const payload = compileCatalog({
      anthropic: {
        models: {
          'claude-sonnet-4-5': {
            name: 'Claude Sonnet 4.5',
            limit: { context: 200_000, output: 0 },
            modalities: { input: ['text', 'image'], output: ['text'] },
          },
        },
      },
    })!

    expect(lookupCatalogEntry(payload, 'proxy/claude-sonnet-4-5')).toEqual({
      name: 'Claude Sonnet 4.5',
      context: 200_000,
      modalities: { input: ['text', 'image'], output: ['text'] },
    })
    expect(lookupCatalogEntry(payload, 'claude-sonnet-4.5')).toEqual({
      name: 'Claude Sonnet 4.5',
      context: 200_000,
      modalities: { input: ['text', 'image'], output: ['text'] },
    })
  })

  it('keeps an empty model entry without inventing price or modalities', () => {
    const payload = compileCatalog({ lone: { models: { m: {} } } })!

    expect(lookupCatalogEntry(payload, 'm')).toEqual({})
    expect(payload.m).toHaveLength(0)
  })

  it('extracts thinking levels from reasoning and reasoning_options', () => {
    const payload = compileCatalog({
      anthropic: {
        models: {
          'claude-opus-4-6': {
            reasoning: true,
            reasoning_options: [
              { type: 'toggle' },
              { type: 'effort', values: ['low', 'medium', 'high', 'max'] },
              { type: 'budget_tokens' },
            ],
          },
          'claude-fable-5': {
            reasoning: true,
            reasoning_options: [
              { type: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] },
            ],
          },
          'claude-haiku-4-5': {
            reasoning: true,
            reasoning_options: [{ type: 'toggle' }, { type: 'budget_tokens' }],
          },
        },
      },
      openai: {
        models: {
          'gpt-4o': { reasoning: false },
          'gpt-5.2': {
            reasoning: true,
            reasoning_options: [
              { type: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh'] },
            ],
          },
        },
      },
      google: {
        models: {
          'gemini-2.5-pro': {
            reasoning: true,
            reasoning_options: [{ type: 'budget_tokens' }],
          },
          'deep-research': {
            reasoning: true,
            reasoning_options: [],
          },
        },
      },
      zai: {
        models: {
          'glm-5': {
            reasoning: true,
            reasoning_options: [{ type: 'toggle' }],
          },
        },
      },
    })!

    expect(lookupCatalogEntry(payload, 'claude-opus-4-6')?.thinkingLevels).toEqual([
      'off',
      'low',
      'medium',
      'high',
      'max',
    ])
    expect(lookupCatalogEntry(payload, 'claude-fable-5')?.thinkingLevels).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(lookupCatalogEntry(payload, 'claude-haiku-4-5')?.thinkingLevels).toEqual([
      'off',
      'minimal',
      'low',
      'medium',
      'high',
    ])
    expect(lookupCatalogEntry(payload, 'gpt-4o')?.thinkingLevels).toEqual([])
    expect(lookupCatalogEntry(payload, 'gpt-5.2')?.thinkingLevels).toEqual([
      'off',
      'low',
      'medium',
      'high',
      'xhigh',
    ])
    expect(lookupCatalogEntry(payload, 'gemini-2.5-pro')?.thinkingLevels).toEqual([
      'minimal',
      'low',
      'medium',
      'high',
    ])
    expect(lookupCatalogEntry(payload, 'deep-research')?.thinkingLevels).toEqual([])
    expect(lookupCatalogEntry(payload, 'glm-5')?.thinkingLevels).toEqual(['off', 'high'])
  })

  it('matches bare model ids against vendor-prefixed catalog entries', () => {
    const payload = compileCatalog({
      google: {
        api: 'https://generativelanguage.googleapis.com/v1beta',
        models: {
          'gemini-2.5-pro': {
            name: 'Gemini 2.5 Pro',
            limit: { context: 1_000_000, output: 65_536 },
          },
        },
      },
      gateway: {
        models: {
          'other/gemini-nano-banana-3': {
            name: 'Other Banana',
            modalities: { input: ['text'], output: ['text'] },
          },
          'google/gemini-nano-banana-3': {
            name: 'Nano Banana 3',
            limit: { context: 131_072, output: 65_536 },
            modalities: { input: ['image', 'text'], output: ['text', 'image'] },
          },
          'vendor/only-prefixed': {
            name: 'Only Prefixed',
            modalities: { input: ['text'], output: ['image'] },
          },
          'vendor/gemini-2.5-pro': {
            name: 'Gateway Copy',
            limit: { context: 64_000, output: 4_096 },
          },
        },
      },
    })!

    // Hint resolves the vendor prefix before falling back to the tail index.
    expect(
      lookupCatalogEntry(payload, 'gemini-nano-banana-3', {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      }),
    ).toEqual({
      name: 'Nano Banana 3',
      context: 131_072,
      output: 65_536,
      modalities: { input: ['image', 'text'], output: ['text', 'image'] },
    })

    // Without hints (custom proxy), tail lookup still finds a prefixed-only entry.
    expect(lookupCatalogEntry(payload, 'only-prefixed')?.modalities?.output).toEqual(['image'])

    // An existing bare entry keeps precedence over a prefixed copy.
    expect(lookupCatalogEntry(payload, 'gemini-2.5-pro')?.name).toBe('Gemini 2.5 Pro')
  })

  it('preserves model type, resolves first-party hosts/protocols and ignores custom hint', () => {
    const payload = compileCatalog({
      openrouter: {
        api: 'https://openrouter.ai/api/v1',
        models: {
          'other/gemini-decision-2': {
            name: 'Other Decision',
            type: 'decision',
            limit: { context: 32_000, output: 0 },
            cost: { input: 9, output: 0 },
          },
          'google/gemini-decision-2': {
            name: 'Gemini Decision 2',
            type: 'decision',
            limit: { context: 262_144, output: 0 },
            cost: { input: 0.1, output: 0 },
            modalities: { input: ['text', 'image'], output: ['text'] },
            reasoning: false,
          },
          'google/imagen-4': {
            name: 'Imagen 4',
            type: 'image',
            limit: { context: 0, output: 0 },
            modalities: { input: ['text'], output: ['image'] },
          },
        },
      },
    })!

    // Google has no `api` field in models.dev, yet baseUrl host and protocol still map to `google`.
    const viaHost = lookupCatalogEntry(payload, 'gemini-decision-2', {
      providerId: 'custom',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    })
    expect(viaHost).toEqual({
      name: 'Gemini Decision 2',
      context: 262_144,
      cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 },
      modalities: { input: ['text', 'image'], output: ['text'] },
      thinkingLevels: [],
      type: 'decision',
    })

    // Custom proxy speaking google-generative-ai resolves via protocol too.
    expect(
      lookupCatalogEntry(payload, 'gemini-decision-2-preview', {
        providerId: 'my-proxy',
        baseUrl: 'https://proxy.example.com/v1beta',
        protocol: 'google-generative-ai',
      })?.name,
    ).toBe('Gemini Decision 2')

    // First-party vendor wins unprefixed tail collisions even without hints.
    expect(lookupCatalogEntry(payload, 'gemini-decision-2')?.name).toBe('Gemini Decision 2')

    // Pricing modifiers like `:free` are never stripped into paid base models.
    expect(lookupCatalogEntry(payload, 'gemini-decision-2:free')).toBeUndefined()

    expect(catalogRolesOf(viaHost!)).toEqual(['decision'])
    expect(catalogRolesOf(lookupCatalogEntry(payload, 'imagen-4')!)).toEqual(['image'])
    expect(
      catalogRolesOf({
        type: 'image',
        modalities: { input: ['text', 'image'], output: ['text', 'image'] },
      }),
    ).toEqual(['chat', 'image'])
    expect(catalogRolesOf({ modalities: { input: ['text'], output: ['text'] } })).toBeUndefined()
  })

  it('derives catalog provider hints from preset, baseUrl, protocol, or saved provider id', () => {
    expect(catalogProviderHintOf({ presetId: 'mimo' })).toBe('xiaomi-token-plan-cn')
    expect(
      catalogProviderHintOf({
        presetId: 'custom',
        providerId: 'google-gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        protocol: 'google-generative-ai',
      }),
    ).toBe('google')
    expect(
      catalogProviderHintOf({
        presetId: 'custom',
        baseUrl: 'https://opencode.ai/inference/go/openai/v1',
        protocol: 'openai-completions',
      }),
    ).toBe('opencode-go')
    expect(
      catalogProviderHintOf({
        presetId: 'custom',
        baseUrl: 'https://relay.example.com/v1',
        protocol: 'anthropic-messages',
      }),
    ).toBe('anthropic')
    expect(catalogProviderHintOf({ presetId: 'custom', providerId: 'custom' })).toBeUndefined()
  })
})
