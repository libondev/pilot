import type { ModelProviderProtocol } from '../../shared/providers/model-provider-schema.js'
import { useI18n } from 'vue-i18n'

/**
 * The protocol list is defined once in shared/providers/model-provider-schema.ts; this is the label
 * half of it.
 * Values are message keys, not translations, so the catalogs stay the only place a string lives.
 */
const protocolKeys: Record<ModelProviderProtocol, string> = {
  'openai-completions': 'settings.providers.protocols.openai',
  'openai-responses': 'settings.providers.protocols.openaiResponses',
  'anthropic-messages': 'settings.providers.protocols.anthropic',
  'google-generative-ai': 'settings.providers.protocols.google',
}

/** A translator for protocol values, reactive to the active locale. */
export const useProtocolLabel = () => {
  const { t } = useI18n()

  return (protocol: ModelProviderProtocol) => t(protocolKeys[protocol])
}
