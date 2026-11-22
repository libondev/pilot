import type { ChatModelRef } from '../chat/chat.js'
import type {
  ModelDefinition,
  ModelProvider,
  ModelProviderProtocol,
  ProviderThinkingParams,
} from './model-provider-schema.js'
import type {
  Api,
  Model,
  ModelCost,
  Models,
  ProviderAuth,
  ProviderHeaders,
  ProviderStreams,
  ThinkingLevelMap,
} from '@earendil-works/pi-ai'
import { createModels, createProvider } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models'
import { zeroModelCost } from './model-catalog.js'
import { defaultModelInput, isRequestModality, modelLimitsOf } from './model-provider-schema.js'
import { detectThinkingParams } from './thinking-params.js'

// Decryption is async (safeStorage offers only async calls), so a resolver may be too
export type ProviderKeyResolver = (
  provider: ModelProvider,
) => string | undefined | Promise<string | undefined>

const providerStreams = (protocol: ModelProviderProtocol): ProviderStreams => {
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

/** The wire value Max maps to per protocol; no entry means pi clamps `max` to `high`. */
const maxThinkingLevel = (
  protocol: ModelProviderProtocol,
): 'high' | 'max' | 'xhigh' | undefined => {
  switch (protocol) {
    case 'anthropic-messages':
      return 'max'
    case 'openai-completions':
      return 'high'
    case 'openai-responses':
      return 'xhigh'
    case 'google-generative-ai':
      return undefined
  }
}

// pi's Model type requires a cost; a model the user never priced is free
const noCost: ModelCost = zeroModelCost

/** pi's catalog is the only record of which Claude releases refuse to be switched off thinking. */
const anthropicCatalogModel = (id: string) =>
  (ANTHROPIC_MODELS as Record<string, Model<'anthropic-messages'>>)[id]

/** `reasoning` must mirror the declared capability: pi's disable flag needs it. */
const toPiModel = (
  provider: ModelProvider,
  model: ModelDefinition,
  thinkingParams: ProviderThinkingParams | undefined,
): Model<Api> => {
  const thinkingLevels = model.thinkingLevels ?? []
  const reasoning = thinkingLevels.length > 0
  // The catalog's list for this id, projected onto the two modalities a request can carry
  const input = (model.modalities?.input ?? []).filter(isRequestModality)
  const catalog =
    provider.protocol === 'anthropic-messages' ? anthropicCatalogModel(model.id) : undefined

  const wireMax = thinkingLevels.includes('max') ? maxThinkingLevel(provider.protocol) : undefined

  // `null` is pi's "this level is unsupported". A model without `off` in its declaration is
  // registered with `off: null`, as is one the catalog marks that way.
  const offUnsupported = catalog?.thinkingLevelMap?.off === null
  const thinkingLevelMap: ThinkingLevelMap = {
    ...(wireMax ? { max: wireMax } : {}),
    ...((reasoning && !thinkingLevels.includes('off')) || offUnsupported ? { off: null } : {}),
  }

  // A model's own wire value wins over the protocol default above: this is how `max` reaches an
  // endpoint that names the tier "ultra". Levels outside the declaration never get here.
  for (const level of thinkingLevels) {
    const wire = model.thinkingLevelAliases?.[level]?.wire

    if (wire) {
      thinkingLevelMap[level] = wire
    }
  }

  return {
    id: model.id,
    name: model.name ?? model.id,
    api: provider.protocol,
    provider: provider.id,
    baseUrl: provider.baseUrl,
    // A model the catalog never described keeps both: pi swaps an image for "(image omitted)", and
    // a text-only endpoint naming the problem beats a screenshot that vanished without a word
    input: input.length > 0 ? input : [...defaultModelInput],
    cost: model.cost ? { ...model.cost } : noCost,
    reasoning,
    ...modelLimitsOf(model),
    // Without this the request carries the legacy token budget newer Claude releases reject.
    ...(catalog?.compat?.forceAdaptiveThinking ? { compat: { forceAdaptiveThinking: true } } : {}),
    // pi merges the level's object into the body only when that level is requested.
    ...(thinkingParams ? { samplingParamsByThinkingLevel: thinkingParams } : {}),
    ...(Object.keys(thinkingLevelMap).length > 0 ? { thinkingLevelMap } : {}),
  }
}

/** The model without per-level parameters: pi reads a request without `reasoning` as `off`. */
export const withoutThinkingLevelParams = (model: Model<Api>): Model<Api> => {
  if (!model.samplingParamsByThinkingLevel) {
    return model
  }

  const { samplingParamsByThinkingLevel: _params, ...rest } = model

  return rest
}

/** Explicit settings win; otherwise a known endpoint is detected, otherwise pi guesses alone. */
const thinkingParamsOf = (provider: ModelProvider): ProviderThinkingParams | undefined =>
  provider.protocol === 'openai-completions'
    ? (provider.thinkingParams ?? detectThinkingParams(provider.baseUrl))
    : undefined

const providerAuth = (provider: ModelProvider, resolveKey: ProviderKeyResolver): ProviderAuth => ({
  apiKey: {
    name: `${provider.name} API key`,
    resolve: async () => {
      if (provider.auth === 'none') {
        // OpenAI-compatible SDKs still demand a non-empty key even when the server ignores it.
        // This placeholder only reaches a local endpoint and is not a user secret.
        return { auth: { apiKey: 'pilot-keyless' } }
      }

      const key = await resolveKey(provider)

      return key ? { auth: { apiKey: key } } : undefined
    },
  },
})

/** Last hook before dispatch; its headers win over the adapter's, but not `content-type`. */
export const providerHeaderOverride = (
  headers: ProviderHeaders | undefined,
): { transformHeaders?: (assembled: ProviderHeaders) => ProviderHeaders } => {
  if (!headers) {
    return {}
  }

  return {
    transformHeaders: (assembled) => {
      const merged: ProviderHeaders = { ...assembled }

      for (const [name, value] of Object.entries(headers)) {
        const lower = name.toLowerCase()

        for (const existing of Object.keys(merged)) {
          if (existing.toLowerCase() === lower) {
            delete merged[existing]
          }
        }

        merged[name] = value
      }

      return merged
    },
  }
}

export const createModelRuntime = (
  providers: ModelProvider[],
  resolveKey: ProviderKeyResolver,
): Models => {
  const models = createModels()

  for (const provider of providers) {
    // A switched-off provider is not registered at all, so nothing can reach its endpoint
    if (provider.disabled === true || provider.models.length === 0) {
      continue
    }

    const thinkingParams = thinkingParamsOf(provider)

    models.setProvider(
      createProvider({
        id: provider.id,
        name: provider.name,
        baseUrl: provider.baseUrl,
        ...(provider.headers ? { headers: provider.headers } : {}),
        auth: providerAuth(provider, resolveKey),
        models: provider.models.map((model) => toPiModel(provider, model, thinkingParams)),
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
