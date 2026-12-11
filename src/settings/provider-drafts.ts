import type {
  ModelDefinition,
  ModelProvider,
  ModelProviderAuth,
  ProviderDraft,
  ThinkingLevelAliases,
} from '../../shared/providers/model-provider-schema.js'
import type { ProviderPreset } from './provider-presets.js'
import type { DeepReadonly } from 'vue'
import { defaultModelThinkingLevels } from '../../shared/chat/chat.js'
import {
  defaultImageApi,
  defaultImageApiFor,
  defaultProviderAuth,
  defaultProviderProtocol,
  providerAuthValues,
} from '../../shared/providers/model-provider-schema.js'

// The editor writes into these rows, so every nested field a model carries has to be its own copy:
// spreading the row alone would leave the aliases shared with the saved provider.
const cloneModel = (model: DeepReadonly<ModelDefinition>): ModelDefinition => ({
  ...model,
  ...(model.cost ? { cost: { ...model.cost } } : {}),
  ...(model.modalities
    ? {
        modalities: {
          input: [...model.modalities.input],
          output: [...model.modalities.output],
        },
      }
    : {}),
  ...(model.thinkingLevels ? { thinkingLevels: [...model.thinkingLevels] } : {}),
  ...(model.defaultThinkingLevel ? { defaultThinkingLevel: model.defaultThinkingLevel } : {}),
  ...(model.thinkingLevelAliases
    ? {
        thinkingLevelAliases: Object.fromEntries(
          Object.entries(model.thinkingLevelAliases).map(([level, alias]) => [level, { ...alias }]),
        ) as ThinkingLevelAliases,
      }
    : {}),
})

/** Every draft the UI can show starts here, so a new field is added once rather than in three places. */
const emptyModel = (): ModelDefinition => ({
  id: '',
  name: '',
  thinkingLevels: [...defaultModelThinkingLevels],
})

export const emptyDraft = (): ProviderDraft => ({
  name: '',
  baseUrl: '',
  protocol: defaultProviderProtocol,
  auth: defaultProviderAuth,
  imageApi: defaultImageApi,
  models: [emptyModel()],
  apiKey: '',
})

export const draftFromProvider = (provider: DeepReadonly<ModelProvider>): ProviderDraft => ({
  id: provider.id,
  name: provider.name,
  baseUrl: provider.baseUrl,
  protocol: provider.protocol,
  auth: provider.auth,
  ...(provider.thinkingParams ? { thinkingParams: provider.thinkingParams } : {}),
  imageApi: provider.imageApi ?? defaultImageApiFor(provider.protocol),
  ...(provider.headers ? { headers: { ...provider.headers } } : {}),
  ...(provider.disabled === true ? { disabled: true } : {}),
  models: provider.models.map(cloneModel),
  apiKey: '',
})

export const draftFromPreset = (preset: ProviderPreset): ProviderDraft => ({
  name: preset.name,
  baseUrl: preset.baseUrl,
  protocol: preset.protocol,
  auth: preset.auth,
  ...(preset.thinkingParams ? { thinkingParams: preset.thinkingParams } : {}),
  imageApi: preset.imageApi ?? defaultImageApiFor(preset.protocol),
  models: [emptyModel()],
  apiKey: '',
})

/** The auth choices come from the list the parser accepts, so the form cannot offer an invalid one. */
export const authValues = providerAuthValues

const authLabelKeys: Record<ModelProviderAuth, string> = {
  'api-key': 'settings.providers.form.authApiKey',
  none: 'settings.providers.form.authNone',
}

export const authLabelKey = (auth: ModelProviderAuth) => authLabelKeys[auth]
