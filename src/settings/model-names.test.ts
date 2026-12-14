import { afterEach, describe, expect, it } from 'vite-plus/test'
import { compileCatalog } from '../../shared/providers/model-catalog.js'
import { setModelCatalogForTest } from './model-limits.js'
import { humanizeModelId, normalizeNames, normalizeRemoteModels } from './model-names.js'

describe('humanizeModelId', () => {
  it('turns a channel-prefixed model id into a readable name', () => {
    expect(humanizeModelId('test/claude-opus-5-5')).toBe('Claude Opus 5.5')
    expect(humanizeModelId('provider/claude-sonnet-5-5')).toBe('Claude Sonnet 5.5')
    expect(humanizeModelId('openai/gpt-6.2-astra')).toBe('GPT 6.2 Astra')
  })

  it('keeps version segments together and leaves a checkpoint number alone', () => {
    expect(humanizeModelId('gemini-4-carbon')).toBe('Gemini 4 Carbon')
    expect(humanizeModelId('deepseek-v4.1-flash-1017')).toBe('DeepSeek V4.1 Flash 1017')
    expect(humanizeModelId('claude-3-5-sonnet-20241022')).toBe('Claude 3.5 Sonnet 20241022')
  })

  it('keeps brand and acronym casing that a plain title case would lose', () => {
    expect(humanizeModelId('minimax-m3.1-flash')).toBe('MiniMax M3.1 Flash')
    expect(humanizeModelId('qwen3.8-max')).toBe('Qwen3.8 Max')
    expect(humanizeModelId('gpt-oss-120b')).toBe('GPT OSS 120b')
  })

  it('leaves an empty id empty', () => {
    expect(humanizeModelId('')).toBe('')
  })
})

describe('normalizeNames', () => {
  it('prefers the catalog name when the listing has none', () => {
    expect(normalizeNames([{ id: 'test/claude-opus-5-5' }], ['Claude Opus 5.5'])).toEqual([
      { id: 'test/claude-opus-5-5', name: 'Claude Opus 5.5' },
    ])
  })

  it('keeps a real vendor display name', () => {
    expect(
      normalizeNames([{ id: 'claude-3-5-sonnet', name: 'Claude 3.5 Sonnet' }], ['ignored']),
    ).toEqual([{ id: 'claude-3-5-sonnet', name: 'Claude 3.5 Sonnet' }])
  })

  it('keeps an upstream price while it rewrites the name', () => {
    const cost = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 }

    expect(normalizeNames([{ id: 'test/claude-opus-5-5', cost }], ['Claude Opus 5.5'])).toEqual([
      { id: 'test/claude-opus-5-5', name: 'Claude Opus 5.5', cost },
    ])
  })

  it('keeps the limits the listing declared while it rewrites the name', () => {
    expect(
      normalizeNames([{ id: 'test/claude-opus-5-5', contextWindow: 131_072 }], ['Claude Opus 5.5']),
    ).toEqual([{ id: 'test/claude-opus-5-5', name: 'Claude Opus 5.5', contextWindow: 131_072 }])
  })

  it('ignores a display name that only repeats the id', () => {
    expect(
      normalizeNames([{ id: 'gemini-4-carbon', name: 'gemini-4-carbon' }], [undefined]),
    ).toEqual([{ id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }])
  })

  it('falls back to a readable id when the catalog is silent', () => {
    expect(normalizeNames([{ id: 'gemini-4-neon' }], [undefined])).toEqual([
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    ])
  })
})

describe('normalizeRemoteModels', () => {
  afterEach(() => {
    setModelCatalogForTest(undefined)
  })

  it('names a catalog id and humanizes one the catalog does not know', async () => {
    setModelCatalogForTest(
      compileCatalog({
        anthropic: { models: { 'claude-opus-5-5': { name: 'Claude Opus 5.5' } } },
      }),
    )

    const models = await normalizeRemoteModels([
      { id: 'test/claude-opus-5-5' },
      { id: 'test/pilot-fixture-model-9' },
    ])

    expect(models[0]?.name).toBe('Claude Opus 5.5')
    expect(models[1]?.name).toBe('Pilot Fixture Model 9')
  })
})
