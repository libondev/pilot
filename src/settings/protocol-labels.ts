import type {
  ModelImageApi,
  ModelProviderProtocol,
} from '../../shared/providers/model-provider-schema.js'
import { useI18n } from 'vue-i18n'

/** The label half of the protocol list; values are message keys. */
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

const imageApiPaths: Record<ModelImageApi, string> = {
  'openai-images': '/images/generations',
  'openrouter-chat-images': '/chat/completions',
  'openrouter-images': '/images',
}

/** Named by the endpoint it posts to, which reads the same in every language. */
export const imageApiLabel = (api: ModelImageApi) => imageApiPaths[api]
