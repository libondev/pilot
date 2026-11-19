import type {
  ModelDefinition,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import { thinkingFormatParams } from '../../shared/providers/thinking-params.js'

/**
 * Starting points for the add form. A preset is a provider without the fields the user supplies
 * (the key) or the main process generates (the id), so it is derived from the draft type rather than
 * redeclared beside it. `draftFromPreset` turns one into a form value.
 */
export type ProviderPreset = Omit<ProviderDraft, 'apiKey' | 'id'> & { id: string }

/** A preset before its models are attached: only the service's own properties are written by hand. */
type ProviderPresetTemplate = Omit<ProviderPreset, 'models'> & { models?: ModelDefinition[] }

/**
 * The model list is absent from every entry a catalog can describe. It is read from the installed
 * `@opencode-ai/models` snapshot instead (shared/providers/preset-catalog.ts), so a preset names the
 * models the vendor serves today rather than the ones it served when this file was last touched.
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
    // Same as Ollama: the ids the catalog lists for LM Studio are not what a given install serves
    models: [],
  },
]

let presets: Promise<Record<string, ModelDefinition[]>> | undefined

/** The generated lists, loaded once: the catalog is its own chunk, needed only after a selection. */
const presetModels = async () => {
  presets ??= import('virtual:model-catalog').then((module) => module.presets)

  return presets
}

/**
 * The preset with its model list attached. Undefined for an id this build does not ship, which is
 * also what a template string the form passes through looks like.
 */
export const loadProviderPreset = async (id: string): Promise<ProviderPreset | undefined> => {
  const template = providerPresets.find((entry) => entry.id === id)

  if (!template) {
    return undefined
  }

  return { ...template, models: template.models ?? (await presetModels())[id] ?? [] }
}
