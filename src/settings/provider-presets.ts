import type { ProviderDraft } from '../../shared/providers/model-provider-schema.js'
import { thinkingFormatParams } from '../../shared/providers/thinking-params.js'

/**
 * Starting points for the add form: a provider without the key and models the user supplies. The model
 * list is fetched from the endpoint, because a build-time guess is rarely what the account serves.
 */
export type ProviderPreset = Omit<ProviderDraft, 'apiKey' | 'models'> & { id: string }

export const providerPresets: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai-responses',
    auth: 'api-key',
    imageApi: 'openai-images',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    protocol: 'anthropic-messages',
    auth: 'api-key',
  },
  {
    id: 'google',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    protocol: 'google-generative-ai',
    auth: 'api-key',
    imageApi: 'google-images',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    protocol: 'openai-completions',
    auth: 'api-key',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    protocol: 'openai-completions',
    auth: 'api-key',
    // Its image models answer a chat completion with an `images` array, not the images endpoint
    imageApi: 'openrouter-chat-images',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    protocol: 'openai-completions',
    auth: 'api-key',
  },
  {
    id: 'opencode-go',
    name: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    protocol: 'openai-completions',
    auth: 'api-key',
  },
  {
    id: 'mimo',
    name: 'Xiaomi MiMo',
    baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
    protocol: 'openai-completions',
    auth: 'api-key',
    // The endpoint is not one pi recognizes; its thinking.type switch is filled in per level, by the
    // same preset the endpoint detection would choose.
    thinkingParams: thinkingFormatParams('thinking'),
  },
  {
    id: 'ollama',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    protocol: 'openai-completions',
    auth: 'none',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    protocol: 'openai-completions',
    auth: 'none',
  },
  {
    id: 'sd-webui',
    name: 'SD WebUI / Forge',
    baseUrl: 'http://127.0.0.1:7860',
    protocol: 'openai-completions',
    auth: 'none',
    imageApi: 'sd-webui',
  },
]

export const providerPresetOf = (id: string): ProviderPreset | undefined =>
  providerPresets.find((entry) => entry.id === id)
