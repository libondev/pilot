import type { ChatEffortLevel, ChatModelRef, ChatThinkingLevel } from '../chat/chat.js'
import type {
  ModelDecisionApi,
  ModelDefinition,
  ModelImageApi,
  ModelProvider,
  ModelProviderProtocol,
} from './model-provider-schema.js'
import type {
  Api,
  ClassifierApi,
  ClassifierModel,
  ImageModel,
  Model,
  Models,
  ProviderClassifier,
  ProviderHeaders,
  ProviderImages,
  ProviderStreams,
  ThinkingLevel,
  ThinkingLevelMap,
} from '@earendil-works/pi-ai'
import { createModels, createProvider, mergeHeaders } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { cloudflareWorkersAISystemOneApi } from '@earendil-works/pi-ai/api/cloudflare-workers-ai-system-one.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { llamaCppClassifyApi } from '@earendil-works/pi-ai/api/llama-cpp-classify.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIDecisionsApi } from '@earendil-works/pi-ai/api/openai-decisions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { openrouterChatImagesApi } from '@earendil-works/pi-ai/api/openrouter-chat-images.lazy'
import { openrouterImagesApi } from '@earendil-works/pi-ai/api/openrouter-images.lazy'
import { piDecisionApi } from '@earendil-works/pi-ai/api/pi-decision.lazy'
import { piImageApi } from '@earendil-works/pi-ai/api/pi-image.lazy'
import { typesafeSystemOneApi } from '@earendil-works/pi-ai/api/typesafe-system-one.lazy'
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models'
import { clampEffortLevel } from '../chat/chat.js'
import { isRecord, omitUndefined } from '../core/guards.js'
import { googleDecisionsApi } from './google-decisions.js'
import { googleImagesApi } from './google-images.js'
import { openRouterChatReasoning } from './image-thinking.js'
import { spellingOf, zeroModelCost } from './model-catalog.js'
import { openaiImagesApi } from './openai-images.js'
import { sdWebuiImagesApi } from './sd-webui-images.js'

/** OpenRouter's chat-image adapter ignores reasoning, so its payload gets the model's effort here. */
const withOpenRouterChatReasoning = (api: ProviderImages): ProviderImages => ({
  generateImages: (model, context, options) => {
    const reasoning = openRouterChatReasoning(model)

    if (!reasoning) {
      return api.generateImages(model, context, options)
    }

    const onPayload = options?.onPayload

    return api.generateImages(model, context, {
      ...options,
      onPayload: async (payload, target) => {
        const next = isRecord(payload) ? { ...payload, reasoning } : payload

        return (await onPayload?.(next, target)) ?? next
      },
    })
  },
})

/** Exhaustive strategy table mapping every `ModelImageApi` to its `ProviderImages` factory. */
const imageApiFactories: Record<ModelImageApi, () => ProviderImages> = {
  'openai-images': openaiImagesApi,
  'google-images': googleImagesApi,
  'openrouter-chat-images': () => withOpenRouterChatReasoning(openrouterChatImagesApi()),
  'openrouter-images': openrouterImagesApi,
  'pi-image': piImageApi,
  'sd-webui': sdWebuiImagesApi,
}

const createImageApiProviders = (): Record<ModelImageApi, ProviderImages> =>
  Object.fromEntries(
    (Object.entries(imageApiFactories) as [ModelImageApi, () => ProviderImages][]).map(
      ([api, create]) => [api, create()],
    ),
  ) as Record<ModelImageApi, ProviderImages>
import {
  defaultDecisionApiFor,
  defaultImageApiFor,
  defaultModelInput,
  hostnameOf,
  isRequestModality,
  keylessApiKeyPlaceholder,
  modelHasRole,
  modelLimitsOf,
} from './model-provider-schema.js'
import { modelThinkingMeta, setModelThinkingMeta } from './thinking-meta.js'

export type ProviderKeyResolver = (
  provider: ModelProvider,
) => string | undefined | Promise<string | undefined>

type ProtocolConfig = {
  streams: () => ProviderStreams
  maxThinkingLevel?: 'high' | 'max' | 'xhigh'
  hidesExplicitOff?: boolean
}

const protocolConfig: Record<ModelProviderProtocol, ProtocolConfig> = {
  'anthropic-messages': {
    streams: anthropicMessagesApi,
    maxThinkingLevel: 'max',
    hidesExplicitOff: true,
  },
  'google-generative-ai': { streams: googleGenerativeAIApi },
  'openai-completions': { streams: openAICompletionsApi, maxThinkingLevel: 'high' },
  'openai-responses': { streams: openAIResponsesApi, maxThinkingLevel: 'xhigh' },
}

const anthropicCatalog = ANTHROPIC_MODELS as Record<string, Model<'anthropic-messages'> | undefined>

/** Gateway aliases carry a prefix (`test/claude-sonnet-5-6`); the table is keyed by the bare release id. */
const anthropicCatalogModel = (id: string): Model<'anthropic-messages'> | undefined => {
  const exact = anthropicCatalog[id]

  if (exact) {
    return exact
  }

  const trimmed = id.trim()
  const key = spellingOf(trimmed.slice(trimmed.lastIndexOf('/') + 1))

  return key
    ? Object.entries(anthropicCatalog).find(
        ([candidate, entry]) => entry !== undefined && spellingOf(candidate) === key,
      )?.[1]
    : undefined
}
const compatThinkingFormatOf = (host: string) => {
  if (host.includes('xiaomimimo.com')) {
    return 'deepseek' as const
  }

  return host.includes('dashscope.aliyuncs.com') ? ('qwen' as const) : undefined
}

const toPiModel = (provider: ModelProvider, model: ModelDefinition): Model<Api> => {
  const levels = model.thinkingLevels ?? []
  const reasoning = levels.length > 0
  const input = (model.modalities?.input ?? []).filter(isRequestModality)
  const catalog =
    provider.protocol === 'anthropic-messages' ? anthropicCatalogModel(model.id) : undefined
  const host = provider.protocol === 'openai-completions' ? hostnameOf(provider.baseUrl) : ''

  const thinkingLevelMap: ThinkingLevelMap = {}
  const wireMax = levels.includes('max')
    ? protocolConfig[provider.protocol].maxThinkingLevel
    : undefined

  if (wireMax) {
    thinkingLevelMap.max = wireMax
  }

  for (const level of levels) {
    const wire = model.thinkingLevelAliases?.[level]?.wire

    if (wire) {
      thinkingLevelMap[level] = wire
    }
  }

  // Applied last so a declared alias cannot send `off` to an Anthropic model that refuses it.
  if ((reasoning && !levels.includes('off')) || catalog?.thinkingLevelMap?.off === null) {
    thinkingLevelMap.off = null
  }

  const compat = omitUndefined({
    // The catalog carries pi's Anthropic feature flags, including the thinking-block drop on a changed prefix.
    ...catalog?.compat,
    // pi enables Anthropic cache_control only when provider id is literally `openrouter`.
    cacheControlFormat:
      host === 'openrouter.ai' && model.id.startsWith('anthropic/')
        ? ('anthropic' as const)
        : undefined,
    // Only OpenAI's own host expects `store: false`; strict compatible servers reject unknown fields.
    supportsStore:
      provider.protocol === 'openai-completions' && host !== 'api.openai.com' ? false : undefined,
    thinkingFormat:
      provider.protocol === 'openai-completions' ? compatThinkingFormatOf(host) : undefined,
  })

  const runtimeModel: Model<Api> = {
    id: model.id,
    name: model.name ?? model.id,
    api: provider.protocol,
    provider: provider.id,
    baseUrl: provider.baseUrl,
    input: input.length > 0 ? input : [...defaultModelInput],
    cost: model.cost ? { ...model.cost } : zeroModelCost,
    reasoning,
    ...modelLimitsOf(model),
    compat: Object.keys(compat).length > 0 ? compat : undefined,
    thinkingLevelMap: Object.keys(thinkingLevelMap).length > 0 ? thinkingLevelMap : undefined,
  }

  setModelThinkingMeta(runtimeModel, {
    levels,
    aliases: model.thinkingLevelAliases,
    defaultLevel: model.defaultThinkingLevel,
  })

  return runtimeModel
}

/** Hides explicit `off` on Anthropic when no level is requested so adaptive-thinking models accept it. */
export const atEndpointPreset = (model: Model<Api>): Model<Api> => {
  const config = (protocolConfig as Record<string, ProtocolConfig | undefined>)[model.api]

  return config?.hidesExplicitOff
    ? { ...model, thinkingLevelMap: { ...model.thinkingLevelMap, off: null } }
    : model
}

export const declaredDefaultThinkingLevel = (model: Model<Api>) =>
  modelThinkingMeta(model)?.defaultLevel
export const lowestThinkingLevel = (model: Model<Api>): ThinkingLevel | undefined =>
  modelThinkingMeta(model)?.levels.find((level) => level !== 'off')

type ThinkingRequest = { model: Model<Api>; reasoning?: ThinkingLevel }

/** Heavy/decision strategy: explicit effort -> model's declared default -> endpoint preset. */
export const preferredThinkingRequest = (
  model: Model<Api>,
  effort?: ChatEffortLevel,
): ThinkingRequest => {
  const resolved: ChatEffortLevel =
    effort && effort !== 'default' ? effort : (declaredDefaultThinkingLevel(model) ?? 'default')

  if (resolved === 'default') {
    return { model: atEndpointPreset(model) }
  }

  return resolved === 'off' ? { model } : { model, reasoning: resolved }
}

/** Lightweight strategy: explicit override -> cheapest declared non-off stop -> endpoint preset. */
export const lowestThinkingRequest = (
  model: Model<Api>,
  override?: ThinkingLevel,
): ThinkingRequest => {
  const reasoning = override ?? lowestThinkingLevel(model)

  return reasoning ? { model, reasoning } : { model: atEndpointPreset(model) }
}

/**
 * A configured side-job level resolved against the model it will run on: clamped to the model's
 * declared stops, and absent when none was configured so each job keeps its own default.
 */
export const sideThinkingRequest = (
  model: Model<Api>,
  effort?: ChatThinkingLevel,
): ThinkingRequest | undefined =>
  effort
    ? preferredThinkingRequest(
        model,
        clampEffortLevel(effort, modelThinkingMeta(model)?.levels ?? []),
      )
    : undefined

const toImageModel = (
  provider: ModelProvider,
  model: ModelDefinition,
): ImageModel<ModelImageApi> => {
  const input = (model.modalities?.input ?? []).filter(isRequestModality)
  const output = (model.modalities?.output ?? []).filter(isRequestModality)
  const imageModel: ImageModel<ModelImageApi> = {
    id: model.id,
    name: model.name ?? model.id,
    type: 'image',
    api: model.imageApi ?? provider.imageApi ?? defaultImageApiFor(provider.protocol),
    provider: provider.id,
    baseUrl: provider.baseUrl,
    input: input.length > 0 ? input : [...defaultModelInput],
    output: output.length > 0 ? output : ['image'],
    cost: model.cost ? { ...model.cost } : zeroModelCost,
  }

  setModelThinkingMeta(imageModel, {
    levels: model.thinkingLevels ?? [],
    aliases: model.thinkingLevelAliases,
    defaultLevel: model.defaultThinkingLevel,
  })

  return imageModel
}

const createClassifierApiProviders = (): Record<ModelDecisionApi, ProviderClassifier> => ({
  'typesafe-system-one': typesafeSystemOneApi(),
  'cloudflare-workers-ai-system-one': cloudflareWorkersAISystemOneApi(),
  'llama-cpp-classify': llamaCppClassifyApi(),
  'openai-decisions': openAIDecisionsApi(),
  'google-decisions': googleDecisionsApi(),
  'pi-decision': piDecisionApi(),
})

const classifierApiFor = (provider: ModelProvider, model: ModelDefinition): ClassifierApi =>
  model.decisionApi ??
  provider.decisionApi ??
  defaultDecisionApiFor(provider.baseUrl, model.id, provider.protocol)

const toClassifierModel = (
  provider: ModelProvider,
  model: ModelDefinition,
): ClassifierModel<ClassifierApi> => {
  const input = (model.modalities?.input ?? []).filter(isRequestModality)

  return {
    id: model.id,
    name: model.name ?? model.id,
    type: 'classifier',
    api: classifierApiFor(provider, model),
    provider: provider.id,
    baseUrl: provider.baseUrl,
    input: input.length > 0 ? input : [...defaultModelInput],
    cost: model.cost ? { ...model.cost } : zeroModelCost,
    contextWindow: modelLimitsOf(model).contextWindow,
  }
}

export const modelRetryOptions = { maxRetries: 5 } as const
export const providerMaxAttempts = modelRetryOptions.maxRetries + 1

/** Last hook before dispatch; user headers win over adapter defaults except `content-type`. */
export const providerHeaderOverride = (
  headers: ProviderHeaders | undefined,
): { transformHeaders?: (assembled: ProviderHeaders) => ProviderHeaders } =>
  headers ? { transformHeaders: (assembled) => mergeHeaders(assembled, headers) ?? assembled } : {}

export const createModelRuntime = (
  providers: ModelProvider[],
  resolveKey: ProviderKeyResolver,
): Models => {
  const models = createModels()

  for (const provider of providers) {
    if (provider.disabled === true || provider.models.length === 0) {
      continue
    }

    const chatModels = provider.models.filter((model) => modelHasRole(model, 'chat'))
    const imageModels = provider.models.filter((model) => modelHasRole(model, 'image'))
    const decisionModels = provider.models.filter((model) => modelHasRole(model, 'decision'))

    if (chatModels.length === 0 && imageModels.length === 0 && decisionModels.length === 0) {
      continue
    }

    const config = protocolConfig[provider.protocol]

    models.setProvider(
      createProvider({
        id: provider.id,
        name: provider.name,
        baseUrl: provider.baseUrl,
        headers: provider.headers,
        auth: {
          apiKey: {
            name: `${provider.name} API key`,
            resolve: async () => {
              if (provider.auth === 'none') {
                return { auth: { apiKey: keylessApiKeyPlaceholder } }
              }

              const key = await resolveKey(provider)

              return key ? { auth: { apiKey: key } } : undefined
            },
          },
        },
        api: chatModels.length > 0 ? config.streams() : undefined,
        images: imageModels.length > 0 ? createImageApiProviders() : undefined,
        classifiers: decisionModels.length > 0 ? createClassifierApiProviders() : undefined,
        models: [
          ...chatModels.map((model) => toPiModel(provider, model)),
          ...imageModels.map((model) => toImageModel(provider, model)),
          ...decisionModels.map((model) => toClassifierModel(provider, model)),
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
