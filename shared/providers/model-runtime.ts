import type { ChatModelRef } from '../chat/chat.js'
import type {
  ModelDefinition,
  ModelImageApi,
  ModelProvider,
  ModelProviderProtocol,
  ProviderThinkingParams,
} from './model-provider-schema.js'
import type {
  Api,
  ImageModel,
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
import { openrouterChatImagesApi } from '@earendil-works/pi-ai/api/openrouter-chat-images.lazy'
import { openrouterImagesApi } from '@earendil-works/pi-ai/api/openrouter-images.lazy'
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models'
import { zeroModelCost } from './model-catalog.js'
import {
  defaultImageApi,
  defaultModelInput,
  isRequestModality,
  modelLimitsOf,
} from './model-provider-schema.js'
import { openaiImagesApi } from './openai-images.js'
import { mergeProviderHeaders } from './provider-headers.js'
import { detectThinkingParams } from './thinking-params.js'

// Decryption is async (safeStorage offers only async calls), so a resolver may be too
export type ProviderKeyResolver = (
  provider: ModelProvider,
) => string | undefined | Promise<string | undefined>

/**
 * What differs between the wire protocols. Each capability is read by a different layer, so this
 * table is the one place a new protocol has to be described.
 */
type ProtocolTraits = {
  streams: () => ProviderStreams
  /** The wire value Max maps to; `undefined` means pi clamps `max` to `high`. */
  maxThinkingLevel: 'high' | 'max' | 'xhigh' | undefined
  /** Whether the protocol accepts a signed thinking block back in the request. */
  replaysSignedThinking: boolean
  /** Anthropic rejects an explicit `thinking: disabled` on models that require adaptive thinking. */
  hidesExplicitOff: boolean
  /** Only this protocol takes per-level sampling parameters from `thinkingParams`. */
  takesSamplingParams: boolean
}

const protocolTraits: Record<ModelProviderProtocol, ProtocolTraits> = {
  'anthropic-messages': {
    streams: anthropicMessagesApi,
    maxThinkingLevel: 'max',
    replaysSignedThinking: true,
    hidesExplicitOff: true,
    takesSamplingParams: false,
  },
  'google-generative-ai': {
    streams: googleGenerativeAIApi,
    maxThinkingLevel: undefined,
    replaysSignedThinking: true,
    hidesExplicitOff: false,
    takesSamplingParams: false,
  },
  'openai-completions': {
    streams: openAICompletionsApi,
    maxThinkingLevel: 'high',
    replaysSignedThinking: false,
    hidesExplicitOff: false,
    takesSamplingParams: true,
  },
  'openai-responses': {
    streams: openAIResponsesApi,
    maxThinkingLevel: 'xhigh',
    replaysSignedThinking: true,
    hidesExplicitOff: false,
    takesSamplingParams: false,
  },
}

export const protocolTraitsOf = (protocol: ModelProviderProtocol) => protocolTraits[protocol]

/** pi's `Api` is a wider string; an id this app did not create has no traits. */
const traitsFor = (api: Api) => (protocolTraits as Record<string, ProtocolTraits | undefined>)[api]

// pi's Model type requires a cost; a model the user never priced is free
const noCost: ModelCost = zeroModelCost

/** pi's catalog is the only record of which Claude releases refuse to be switched off thinking. */
const anthropicCatalogModel = (id: string) =>
  (ANTHROPIC_MODELS as Record<string, Model<'anthropic-messages'>>)[id]

/**
 * Hosts whose OpenAI-compatible endpoint accepts Anthropic `cache_control` on Anthropic models.
 * Keyed by hostname, so a path or a lookalike domain cannot opt in by accident.
 */
const anthropicCacheHosts = new Set(['openrouter.ai'])

const hostnameOf = (baseUrl: string) => {
  try {
    return new URL(baseUrl).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * pi enables Anthropic cache_control only when the provider id is exactly `openrouter`. A custom id
 * pointed at the same host is the one case the app settles itself.
 */
const cacheControlFormatOf = (provider: ModelProvider, model: ModelDefinition) =>
  provider.protocol === 'openai-completions' &&
  anthropicCacheHosts.has(hostnameOf(provider.baseUrl)) &&
  model.id.startsWith('anthropic/')
    ? ('anthropic' as const)
    : undefined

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

  const wireMax = thinkingLevels.includes('max')
    ? protocolTraits[provider.protocol].maxThinkingLevel
    : undefined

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

  // The catalog knows which Claude releases require adaptive thinking; the cache format is the one
  // compatibility the app infers, so a custom gateway id still reaches OpenRouter's cache.
  const cacheControlFormat = cacheControlFormatOf(provider, model)
  const compat = {
    // Without this the request carries the legacy token budget newer Claude releases reject.
    ...(catalog?.compat?.forceAdaptiveThinking ? { forceAdaptiveThinking: true } : {}),
    ...(cacheControlFormat ? { cacheControlFormat } : {}),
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
    ...(Object.keys(compat).length > 0 ? { compat } : {}),
    // pi merges the level's object into the body only when that level is requested.
    ...(thinkingParams ? { samplingParamsByThinkingLevel: thinkingParams } : {}),
    ...(Object.keys(thinkingLevelMap).length > 0 ? { thinkingLevelMap } : {}),
  }
}

/**
 * The model as the endpoint's own preset sees it: no per-level parameters and, on Anthropic, no
 * explicit off. Without `off: null` pi writes `thinking.type.disabled`, which models that require
 * adaptive thinking reject; other protocols keep their off field, which they accept.
 */
export const atEndpointPreset = (model: Model<Api>): Model<Api> => {
  const { samplingParamsByThinkingLevel: _params, ...rest } = model

  return traitsFor(model.api)?.hidesExplicitOff
    ? { ...rest, thinkingLevelMap: { ...model.thinkingLevelMap, off: null } }
    : rest
}

/** An image model's wire protocol: its own choice, then the provider's, then the OpenAI-style one. */
const imageApiOf = (provider: ModelProvider, model: ModelDefinition): ModelImageApi =>
  model.imageApi ?? provider.imageApi ?? defaultImageApi

const toImageModel = (
  provider: ModelProvider,
  model: ModelDefinition,
): ImageModel<ModelImageApi> => {
  const output = (model.modalities?.output ?? []).filter(
    (modality): modality is 'text' | 'image' => modality === 'text' || modality === 'image',
  )

  return {
    id: model.id,
    name: model.name ?? model.id,
    type: 'image',
    api: imageApiOf(provider, model),
    provider: provider.id,
    baseUrl: provider.baseUrl,
    input: (model.modalities?.input ?? []).filter(isRequestModality),
    output: output.length > 0 ? output : ['image'],
    cost: model.cost ? { ...model.cost } : noCost,
  }
}

/** Explicit settings win; otherwise a known endpoint is detected, otherwise pi guesses alone. */
const thinkingParamsOf = (provider: ModelProvider): ProviderThinkingParams | undefined =>
  protocolTraits[provider.protocol].takesSamplingParams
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

/**
 * pi retries the SDK call itself on 408/409/429/5xx and a `retry-after`, before a stream starts; a
 * break after the first token is not retried here. Its 60s cap fails fast when the server asks longer.
 */
export const modelRetryOptions = { maxRetries: 2 } as const

/** Last hook before dispatch; its headers win over the adapter's, but not `content-type`. */
export const providerHeaderOverride = (
  headers: ProviderHeaders | undefined,
): { transformHeaders?: (assembled: ProviderHeaders) => ProviderHeaders } => {
  if (!headers) {
    return {}
  }

  return {
    transformHeaders: (assembled) => mergeProviderHeaders(assembled, headers),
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

    const chatModels = provider.models.filter((model) => model.type !== 'image')
    const imageModels = provider.models.filter((model) => model.type === 'image')
    const thinkingParams = thinkingParamsOf(provider)

    models.setProvider(
      createProvider({
        id: provider.id,
        name: provider.name,
        baseUrl: provider.baseUrl,
        ...(provider.headers ? { headers: provider.headers } : {}),
        auth: providerAuth(provider, resolveKey),
        // Both halves share the endpoint and key: a provider may serve chat and image models at once
        ...(chatModels.length > 0 ? { api: protocolTraits[provider.protocol].streams() } : {}),
        ...(imageModels.length > 0
          ? {
              images: {
                'openai-images': openaiImagesApi(),
                'openrouter-chat-images': openrouterChatImagesApi(),
                'openrouter-images': openrouterImagesApi(),
              },
            }
          : {}),
        models: [
          ...chatModels.map((model) => toPiModel(provider, model, thinkingParams)),
          ...imageModels.map((model) => toImageModel(provider, model)),
        ],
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
