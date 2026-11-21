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
import {
  defaultModelContextWindow,
  defaultModelInput,
  defaultModelMaxTokens,
  isRequestModality,
} from './model-provider-schema.js'
import { detectThinkingParams } from './thinking-params.js'

// Decryption is asynchronous (safeStorage only offers async calls now), so a resolver may be too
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

/**
 * The wire value the Max thinking tier maps to, per protocol. Anthropic's adaptive-thinking models
 * take `max` effort directly and the Responses API tops out at `xhigh`; chat-completions endpoints
 * keep `high` on the wire, because the per-level parameters merge last and a dialect's `max` entry
 * (for example `{"reasoning_effort":"xhigh"}`) overrides it. Google has no level past `high`, so no
 * map entry: pi clamps a stray `max` back down instead of sending a value the endpoint rejects.
 */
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
const noCost: ModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

/**
 * pi's own catalog is the only place that records which Claude releases accept thinking only as
 * adaptive and which refuse to be switched off; a provider built from settings carries no compat.
 */
const anthropicCatalogModel = (id: string) =>
  (ANTHROPIC_MODELS as Record<string, Model<'anthropic-messages'>>)[id]

/**
 * Values pi-ai needs that the settings form does not ask for. `reasoning` must mirror the model's
 * declared capability regardless of what a run asks for: pi only sends the provider's explicit
 * disable flag for a model that declares reasoning, and providers whose thinking is on by default
 * think anyway without it.
 */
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

  // Without a map entry pi treats `max` as unsupported and clamps it to `high`, which is exactly
  // what a model without the tier should get — including a session that still carries the level.
  const wireMax = thinkingLevels.includes('max') ? maxThinkingLevel(provider.protocol) : undefined

  // `null` is pi's own spelling of "this level is unsupported", and `off` is one of its levels: a
  // model whose declaration carries no `off` is registered with `off: null`, so pi refuses to send
  // a disable flag even for a request that still asks for it. A model the catalog marks the same
  // way keeps that even when the settings declare `off`: the endpoint rejects the flag.
  const offUnsupported = catalog?.thinkingLevelMap?.off === null
  const thinkingLevelMap: ThinkingLevelMap = {
    ...(wireMax ? { max: wireMax } : {}),
    ...((reasoning && !thinkingLevels.includes('off')) || offUnsupported ? { off: null } : {}),
  }

  // A model's own wire value wins over the protocol default above: this is how a stop the app calls
  // `max` reaches an endpoint that names the same tier "ultra". Levels outside the declaration are
  // skipped, which the parser already rejects on the way in.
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
    // A model the catalog never described keeps both: pi swaps an image for "(image omitted)", and a
    // text-only endpoint naming the problem itself beats a screenshot that vanished without a word
    input: input.length > 0 ? input : [...defaultModelInput],
    cost: model.cost ? { ...model.cost } : noCost,
    reasoning,
    contextWindow: model.contextWindow ?? defaultModelContextWindow,
    maxTokens: model.maxTokens ?? defaultModelMaxTokens,
    // pi sends effort-based thinking only for a model whose compat says so; without this the
    // request carries the legacy token budget that newer Claude releases reject.
    ...(catalog?.compat?.forceAdaptiveThinking ? { compat: { forceAdaptiveThinking: true } } : {}),
    // pi merges the level's object into the request body only when that level is requested, so
    // `off` entries are the one thing that can reach an endpoint pi does not recognize
    ...(thinkingParams ? { samplingParamsByThinkingLevel: thinkingParams } : {}),
    ...(Object.keys(thinkingLevelMap).length > 0 ? { thinkingLevelMap } : {}),
  }
}

/**
 * The same model with no per-level request parameters, for a run that asks for no level at all. pi
 * reads a request without `reasoning` as `off` and merges that entry, which on an endpoint with a
 * thinking toggle is an explicit "switch thinking off" rather than the preset the run wanted.
 */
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

/**
 * pi's last hook before dispatch: it runs after auth and request headers, and adapters merge the result
 * above their own identity, model and session-affinity headers, so a provider value wins over all of
 * them. Only body headers the SDK writes afterwards (`content-type`) still win. Names are compared
 * case-insensitively, like pi does.
 */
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
