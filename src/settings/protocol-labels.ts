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

const imageApiKeys: Record<ModelImageApi, string> = {
  'openai-images': 'settings.providers.imageApis.openai',
  'openrouter-images': 'settings.providers.imageApis.chat',
}

/** The label half of the image API list, named by wire shape rather than by the vendor that ships it. */
export const useImageApiLabel = () => {
  const { t } = useI18n()

  return (api: ModelImageApi) => t(imageApiKeys[api])
}
