import type {
  ModelDecisionApi,
  ModelImageApi,
  ModelProviderProtocol,
} from '../../shared/providers/model-provider-schema.js'
import { useI18n } from 'vue-i18n'
import { decisionApiPaths, imageApiPaths } from '../../shared/providers/model-provider-schema.js'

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

const imageApiNames: Record<ModelImageApi, string> = {
  'openai-images': 'OpenAI Images',
  'google-images': 'Google Gemini',
  'openrouter-chat-images': 'OpenRouter Chat',
  'openrouter-images': 'OpenRouter Images',
  'pi-image': 'Pi Image',
  'sd-webui': 'SD WebUI',
}

/** Protocol name plus the endpoint it posts to, which stays unambiguous in every language. */
export const imageApiLabel = (api: ModelImageApi) => `${imageApiNames[api]} (${imageApiPaths[api]})`

const decisionApiNames: Record<ModelDecisionApi, string> = {
  'openai-decisions': 'OpenAI Decisions',
  'google-decisions': 'Google Gemini',
  'typesafe-system-one': 'System One',
  'cloudflare-workers-ai-system-one': 'Cloudflare Workers AI',
  'llama-cpp-classify': 'llama.cpp',
  'pi-decision': 'Pi Decision',
}

export const decisionApiLabel = (api: ModelDecisionApi) =>
  `${decisionApiNames[api]} (${decisionApiPaths[api]})`
