import type { ChatModelRef } from '../chat/chat.js'
import type {
  ModelDefinition,
  ModelProvider,
  ModelProviderProtocol,
} from './model-provider-schema.js'
import type {
  Api,
  Model,
  ModelInputModality,
  Models,
  ProviderAuth,
  ProviderStreams,
} from '@earendil-works/pi-ai'
import { createModels, createProvider } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'

/** What a model without a declared window is measured against, in the chat and in the request. */
export const defaultContextWindow = 128_000

export type ProviderKeyResolver = (provider: ModelProvider) => string | undefined

export const providerStreams = (protocol: ModelProviderProtocol): ProviderStreams => {
  switch (protocol) {
    case 'anthropic-messages':
      return anthropicMessagesApi()
    case 'google-generative-ai':
      return googleGenerativeAIApi()
    case 'openai-completions':
      return openAICompletionsApi()
    case 'openai-responses':
      return openAIResponsesApi()
  }
}

/**
 * Values pi-ai needs that the settings form does not ask for. Thinking needs both sides to agree:
 * the model declares the capability, the chat asks for a level above `off`.
 */
const toPiModel = (
  provider: ModelProvider,
  model: ModelDefinition,
  thinking: boolean,
): Model<Api> => ({
  id: model.id,
  name: model.name ?? model.id,
  api: provider.protocol,
  provider: provider.id,
  baseUrl: provider.baseUrl,
  input: ['text'] as ModelInputModality[],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: thinking && Boolean(model.reasoning),
  contextWindow: model.contextWindow ?? defaultContextWindow,
  maxTokens: model.maxTokens ?? 8_192,
})

const providerAuth = (provider: ModelProvider, resolveKey: ProviderKeyResolver): ProviderAuth => ({
  apiKey: {
    name: `${provider.name} API key`,
    resolve: async () => {
      if (provider.auth === 'none') {
        // OpenAI-compatible SDKs still demand a non-empty key even when the server ignores it.
        // This placeholder only reaches a local endpoint and is not a user secret.
        return { auth: { apiKey: 'pilot-keyless' } }
      }

      const key = resolveKey(provider)

      return key ? { auth: { apiKey: key } } : undefined
    },
  },
})

export const createModelRuntime = (
  providers: ModelProvider[],
  resolveKey: ProviderKeyResolver,
  /** Whether the chat asked for a level above `off`; the model still has to declare the capability. */
  thinking: boolean,
): Models => {
  const models = createModels()

  for (const provider of providers) {
    if (provider.models.length === 0) {
      continue
    }

    models.setProvider(
      createProvider({
        id: provider.id,
        name: provider.name,
        baseUrl: provider.baseUrl,
        auth: providerAuth(provider, resolveKey),
        models: provider.models.map((model) => toPiModel(provider, model, thinking)),
        api: providerStreams(provider.protocol),
      }),
    )
  }

  return models
}

export const findProviderModel = (providers: ModelProvider[], ref: ChatModelRef) => {
  const provider = providers.find((entry) => entry.id === ref.providerId)
  const model = provider?.models.find((entry) => entry.id === ref.modelId)

  return provider && model ? { provider, model } : undefined
}
