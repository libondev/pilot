import type {
  ModelDefinition,
  ModelProvider,
  ModelProviderAuth,
  ProviderDraft,
} from '../../shared/providers/model-provider-schema.js'
import type { ProviderPreset } from './provider-presets.js'
import type { DeepReadonly } from 'vue'
import {
  defaultProviderAuth,
  defaultProviderProtocol,
  providerAuthValues,
} from '../../shared/providers/model-provider-schema.js'

/**
 * Every draft the UI can show starts here, so a new `ProviderDraft` field is added in one place
 * instead of in the empty form, the edit form and each preset.
 */
export const emptyModel = (): ModelDefinition => ({ id: '', name: '' })

export const emptyDraft = (): ProviderDraft => ({
  name: '',
  baseUrl: '',
  protocol: defaultProviderProtocol,
  auth: defaultProviderAuth,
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
  // Carried through the form so saving an edit leaves the switch where the list put it
  ...(provider.disabled === true ? { disabled: true } : {}),
  models: provider.models.map((model) => ({ ...model })),
  apiKey: '',
})

export const draftFromPreset = (preset: ProviderPreset): ProviderDraft => ({
  name: preset.name,
  baseUrl: preset.baseUrl,
  protocol: preset.protocol,
  auth: preset.auth,
  ...(preset.thinkingParams ? { thinkingParams: preset.thinkingParams } : {}),
  models: preset.models.map((model) => ({ ...model })),
  apiKey: '',
})

/** The auth choices come from the list the parser accepts, so the form cannot offer an invalid one. */
export const authValues = providerAuthValues

const authLabelKeys: Record<ModelProviderAuth, string> = {
  'api-key': 'settings.providers.form.authApiKey',
  none: 'settings.providers.form.authNone',
}

export const authLabelKey = (auth: ModelProviderAuth) => authLabelKeys[auth]
