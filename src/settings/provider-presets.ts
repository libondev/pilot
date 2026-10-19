import type {
  ModelDefinition,
  ModelProviderAuth,
  ModelProviderProtocol,
  ProviderDraft,
} from '../../shared/model-provider-schema.js'

/**
 * Starting points for the add form. Nothing here is authoritative: the user can edit every field,
 * and the model metadata is only a default for the context budget and output limit.
 */
export type ProviderPreset = {
  id: string
  name: string
  baseUrl: string
  protocol: ModelProviderProtocol
  auth: ModelProviderAuth
  models: ModelDefinition[]
}

const model = (
  id: string,
  name: string,
  options: { contextWindow?: number; maxTokens?: number; reasoning?: boolean } = {},
): ModelDefinition => ({
  id,
  name,
  ...options,
})

export const providerPresets: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai-responses',
    auth: 'api-key',
    models: [
      model('gpt-4.1', 'GPT-4.1', { contextWindow: 1_047_576, maxTokens: 32_768 }),
      model('gpt-4o', 'GPT-4o', { contextWindow: 128_000, maxTokens: 16_384 }),
      model('o4-mini', 'o4-mini', { contextWindow: 200_000, maxTokens: 100_000, reasoning: true }),
    ],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    protocol: 'anthropic-messages',
    auth: 'api-key',
    models: [
      model('claude-sonnet-4-5', 'Claude Sonnet 4.5', {
        contextWindow: 200_000,
        maxTokens: 64_000,
        reasoning: true,
      }),
      model('claude-opus-4-1', 'Claude Opus 4.1', {
        contextWindow: 200_000,
        maxTokens: 32_000,
        reasoning: true,
      }),
      model('claude-3-5-haiku-latest', 'Claude 3.5 Haiku', {
        contextWindow: 200_000,
        maxTokens: 8_192,
      }),
    ],
  },
  {
    id: 'google',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    protocol: 'google-generative-ai',
    auth: 'api-key',
    models: [
      model('gemini-2.5-pro', 'Gemini 2.5 Pro', {
        contextWindow: 1_048_576,
        maxTokens: 65_536,
        reasoning: true,
      }),
      model('gemini-2.5-flash', 'Gemini 2.5 Flash', {
        contextWindow: 1_048_576,
        maxTokens: 65_536,
      }),
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    protocol: 'openai-completions',
    auth: 'api-key',
    models: [
      model('deepseek-chat', 'DeepSeek Chat', { contextWindow: 128_000, maxTokens: 8_192 }),
      model('deepseek-reasoner', 'DeepSeek Reasoner', {
        contextWindow: 128_000,
        maxTokens: 64_000,
        reasoning: true,
      }),
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'openai-completions',
    auth: 'api-key',
    models: [
      model('openai/gpt-4.1', 'GPT-4.1', { contextWindow: 1_047_576, maxTokens: 32_768 }),
      model('anthropic/claude-sonnet-4.5', 'Claude Sonnet 4.5', {
        contextWindow: 200_000,
        maxTokens: 64_000,
        reasoning: true,
      }),
      model('google/gemini-2.5-pro', 'Gemini 2.5 Pro', {
        contextWindow: 1_048_576,
        maxTokens: 65_536,
        reasoning: true,
      }),
    ],
  },
  {
    id: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    protocol: 'openai-completions',
    auth: 'none',
    models: [
      model('llama3.2', 'Llama 3.2', { contextWindow: 128_000, maxTokens: 8_192 }),
      model('qwen3', 'Qwen 3', { contextWindow: 32_768, maxTokens: 8_192 }),
    ],
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    protocol: 'openai-completions',
    auth: 'none',
    models: [model('local-model', 'Local model', { contextWindow: 32_768, maxTokens: 8_192 })],
  },
]

export const presetDraft = (preset: ProviderPreset): ProviderDraft => ({
  name: preset.name,
  baseUrl: preset.baseUrl,
  protocol: preset.protocol,
  auth: preset.auth,
  models: preset.models.map((entry) => ({ ...entry })),
  apiKey: '',
})
