import type { ModelProvider } from './model-providers.js'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import {
  createProviderId,
  deleteModelProvider,
  modelProvidersFile,
  parseProviderDraft,
  readModelProviders,
  saveModelProvider,
} from './model-providers.js'

const provider = (overrides: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'deepseek',
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  protocol: 'openai-completions',
  auth: 'api-key',
  models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
  ...overrides,
})

const validDraft = {
  name: 'X',
  baseUrl: 'https://example.com/v1',
  protocol: 'openai-completions',
  auth: 'api-key',
  models: [{ id: 'model-a' }],
}

describe('model providers', () => {
  let dir: string
  const previousHome = process.env.PILOT_HOME

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pilot-models-'))
    process.env.PILOT_HOME = dir
  })

  afterEach(() => {
    if (previousHome === undefined) {
      delete process.env.PILOT_HOME
    } else {
      process.env.PILOT_HOME = previousHome
    }

    rmSync(dir, { recursive: true, force: true })
  })

  it('derives a readable, unique id from the provider name', () => {
    expect(createProviderId('DeepSeek', [])).toBe('deepseek')
    expect(createProviderId('DeepSeek', ['deepseek'])).toBe('deepseek-2')
    expect(createProviderId('DeepSeek', ['deepseek', 'deepseek-2'])).toBe('deepseek-3')
    expect(createProviderId('深度求索', [])).toBe('provider')
  })

  it('normalizes a provider draft', () => {
    expect(
      parseProviderDraft({
        name: '  DeepSeek  ',
        baseUrl: ' https://api.deepseek.com/v1 ',
        protocol: 'openai-compatible',
        models: [
          { id: ' deepseek-chat ', name: ' DeepSeek Chat ' },
          { id: 'deepseek-reasoner', name: '' },
        ],
        apiKey: '  sk-test  ',
      }),
    ).toEqual({
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      protocol: 'openai-completions',
      auth: 'api-key',
      models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-reasoner' }],
      apiKey: 'sk-test',
    })
  })

  it('keeps optional model metadata for the runtime', () => {
    const draft = parseProviderDraft({
      ...validDraft,
      models: [{ id: 'reasoner', contextWindow: 128_000, maxTokens: 64_000, reasoning: true }],
    })

    expect(draft.models[0]).toEqual({
      id: 'reasoner',
      contextWindow: 128_000,
      maxTokens: 64_000,
      reasoning: true,
    })
  })

  it('rejects drafts that would produce an unusable provider', () => {
    expect(() => parseProviderDraft({ ...validDraft, models: [] })).toThrow(
      /models\.draft\.modelsRequired/,
    )
    expect(() => parseProviderDraft({ ...validDraft, models: [{ id: 'a' }, { id: 'a' }] })).toThrow(
      /models\.model\.idDuplicate/,
    )
    expect(() => parseProviderDraft({ ...validDraft, baseUrl: 'ftp://example.com' })).toThrow(
      /models\.provider\.baseUrlScheme/,
    )
    expect(() =>
      parseProviderDraft({ ...validDraft, apiKey: 'sk-test', removeApiKey: true }),
    ).toThrow(/models\.draft\.keyConflict/)
    expect(() => parseProviderDraft({ ...validDraft, id: '../escape' })).toThrow(
      /models\.draft\.idInvalid/,
    )
  })

  it('supports keyless providers without allowing a key', () => {
    expect(parseProviderDraft({ ...validDraft, auth: 'none' }).auth).toBe('none')
    expect(() => parseProviderDraft({ ...validDraft, auth: 'none', apiKey: 'sk-test' })).toThrow(
      /models\.draft\.keyForbidden/,
    )
  })

  it('round-trips providers and keeps the file free of secrets', () => {
    saveModelProvider(provider({ credential: 'deepseek' }))
    saveModelProvider(
      provider({
        id: 'local',
        name: 'Local',
        baseUrl: 'http://localhost:11434/v1',
        auth: 'none',
        models: [{ id: 'llama3', contextWindow: 32_768 }],
      }),
    )

    expect(readModelProviders()).toEqual([
      provider({ credential: 'deepseek' }),
      provider({
        id: 'local',
        name: 'Local',
        baseUrl: 'http://localhost:11434/v1',
        auth: 'none',
        models: [{ id: 'llama3', contextWindow: 32_768 }],
      }),
    ])

    const text = readFileSync(modelProvidersFile(), 'utf8')
    expect(text).toContain('"version": 1')
    expect(text).toContain('"credential": "deepseek"')
    expect(text).toContain('"auth": "none"')
    expect(text).not.toContain('sk-')
  })

  it('deletes one provider without touching its neighbours', () => {
    saveModelProvider(provider())
    saveModelProvider(provider({ id: 'local', name: 'Local' }))

    deleteModelProvider('deepseek')

    expect(readModelProviders().map((entry) => entry.id)).toEqual(['local'])
  })

  it('preserves comments and formatting when patching a hand-edited file', () => {
    writeFileSync(
      modelProvidersFile(),
      '{\n  // keep this provider list\n  "version": 1,\n  "providers": {}\n}\n',
    )

    saveModelProvider(provider())

    expect(readFileSync(modelProvidersFile(), 'utf8')).toContain('// keep this provider list')
  })

  it('accepts a hand-written file without a version field and upgrades old protocols', () => {
    writeFileSync(
      modelProvidersFile(),
      JSON.stringify({
        providers: {
          local: {
            name: 'Local',
            baseUrl: 'http://localhost:11434/v1',
            protocol: 'openai-compatible',
            models: [{ id: 'llama3' }],
          },
        },
      }),
    )

    const [local] = readModelProviders()

    expect(local).toMatchObject({
      id: 'local',
      protocol: 'openai-completions',
      auth: 'api-key',
    })
  })

  it('reports duplicate model ids in a hand-edited file', () => {
    writeFileSync(
      modelProvidersFile(),
      JSON.stringify({
        version: 1,
        providers: {
          bad: {
            name: 'Bad',
            baseUrl: 'https://example.com/v1',
            protocol: 'openai-completions',
            models: [{ id: 'a' }, { id: 'a' }],
          },
        },
      }),
    )

    expect(() => readModelProviders()).toThrow(/models\.model\.idDuplicate/)
  })
})
