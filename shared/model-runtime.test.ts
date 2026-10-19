import type { ModelProvider } from './model-provider-schema.js'
import { describe, expect, it } from 'vite-plus/test'
import {
  createModelRuntime,
  findProviderModel,
  providerStreams,
  toPiModel,
} from './model-runtime.js'

const provider: ModelProvider = {
  id: 'local',
  name: 'Local',
  baseUrl: 'http://localhost:11434/v1',
  protocol: 'openai-completions',
  auth: 'none',
  models: [
    {
      id: 'llama3.2',
      name: 'Llama 3.2',
      contextWindow: 32_768,
      maxTokens: 4_096,
      reasoning: true,
    },
  ],
}

describe('model runtime', () => {
  it('fills the fields pi-ai requires from the provider config', () => {
    expect(toPiModel(provider, provider.models[0])).toMatchObject({
      id: 'llama3.2',
      name: 'Llama 3.2',
      api: 'openai-completions',
      provider: 'local',
      baseUrl: 'http://localhost:11434/v1',
      input: ['text'],
      reasoning: true,
      contextWindow: 32_768,
      maxTokens: 4_096,
    })
  })

  it('registers a keyless provider', () => {
    const models = createModelRuntime([provider], () => {
      throw new Error('a keyless provider must not ask for a key')
    })

    expect(models.getModel('local', 'llama3.2')).toMatchObject({ id: 'llama3.2' })
  })

  it('has a stream implementation for every protocol', () => {
    expect(providerStreams('openai-completions')).toBeTruthy()
    expect(providerStreams('openai-responses')).toBeTruthy()
    expect(providerStreams('anthropic-messages')).toBeTruthy()
    expect(providerStreams('google-generative-ai')).toBeTruthy()
  })

  it('finds a provider and model by reference', () => {
    expect(findProviderModel([provider], { providerId: 'local', modelId: 'llama3.2' })).toBeTruthy()
    expect(
      findProviderModel([provider], { providerId: 'local', modelId: 'missing' }),
    ).toBeUndefined()
  })
})
