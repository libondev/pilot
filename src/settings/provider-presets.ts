import type {
  ModelDefinition,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import { thinkingFormatParams } from '../../shared/providers/thinking-params.js'

/**
 * Starting points for the add form: a provider without the key and id the user or main process supplies.
 */
export type ProviderPreset = Omit<ProviderDraft, 'apiKey' | 'id'> & { id: string }

type ProviderPresetTemplate = Omit<ProviderPreset, 'models'> & { models?: ModelDefinition[] }

/**
 * No entry carries a model list: it is read from the installed `@opencode-ai/models` snapshot, so a
 * preset names what the vendor serves today.
 */
export const providerPresets: ProviderPresetTemplate[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    protocol: 'openai-responses',
    auth: 'api-key',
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
    imageApi: 'openrouter-images',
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
    // A local server serves whatever its user pulled, so no catalog knows the ids; one is typed in
    models: [],
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    baseUrl: 'http://localhost:1234/v1',
    protocol: 'openai-completions',
    auth: 'none',
    models: [],
  },
]

let presets: Promise<Record<string, ModelDefinition[]>> | undefined

/** The generated lists, loaded once: the catalog is its own chunk, needed only after a selection. */
const presetModels = async () => {
  presets ??= import('virtual:model-catalog').then((module) => module.presets)

  return presets
}

/** The preset with its model list attached; undefined for an id this build does not ship. */
export const loadProviderPreset = async (id: string): Promise<ProviderPreset | undefined> => {
  const template = providerPresets.find((entry) => entry.id === id)

  if (!template) {
    return undefined
  }

  return { ...template, models: template.models ?? (await presetModels())[id] ?? [] }
}
