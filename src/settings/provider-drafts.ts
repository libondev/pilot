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
  defaultDecisionApi,
  defaultDecisionApiFor,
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
  roles: model.roles ? [...model.roles] : undefined,
  cost: model.cost ? { ...model.cost } : undefined,
  modalities: model.modalities
    ? { input: [...model.modalities.input], output: [...model.modalities.output] }
    : undefined,
  thinkingLevels: model.thinkingLevels ? [...model.thinkingLevels] : undefined,
  thinkingLevelAliases: model.thinkingLevelAliases
    ? (Object.fromEntries(
        Object.entries(model.thinkingLevelAliases).map(([level, alias]) => [level, { ...alias }]),
      ) as ThinkingLevelAliases)
    : undefined,
})

export const emptyModel = (): ModelDefinition => ({
  id: '',
  name: '',
  thinkingLevels: [...defaultModelThinkingLevels],
})

export const emptyDraft = (): ProviderDraft => ({
  name: '',
  baseUrl: '',
  website: '',
  protocol: defaultProviderProtocol,
  auth: defaultProviderAuth,
  imageApi: defaultImageApi,
  decisionApi: defaultDecisionApi,
  models: [emptyModel()],
  apiKey: '',
})

export const draftFromProvider = (provider: DeepReadonly<ModelProvider>): ProviderDraft => ({
  id: provider.id,
  name: provider.name,
  baseUrl: provider.baseUrl,
  protocol: provider.protocol,
  auth: provider.auth,
  imageApi: provider.imageApi ?? defaultImageApiFor(provider.protocol),
  decisionApi:
    provider.decisionApi ?? defaultDecisionApiFor(provider.baseUrl, undefined, provider.protocol),
  headers: provider.headers ? { ...provider.headers } : undefined,
  website: provider.website ?? '',
  disabled: provider.disabled,
  models: provider.models.map(cloneModel),
  apiKey: '',
})

export const draftFromPreset = (preset: ProviderPreset): ProviderDraft => ({
  name: preset.name,
  baseUrl: preset.baseUrl,
  website: '',
  protocol: preset.protocol,
  auth: preset.auth,
  imageApi: preset.imageApi ?? defaultImageApiFor(preset.protocol),
  decisionApi:
    preset.decisionApi ?? defaultDecisionApiFor(preset.baseUrl, undefined, preset.protocol),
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
