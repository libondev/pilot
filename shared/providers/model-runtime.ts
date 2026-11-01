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
  ModelInputModality,
  Models,
  ProviderAuth,
  ProviderStreams,
  ThinkingLevelMap,
} from '@earendil-works/pi-ai'
import { createModels, createProvider } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { defaultModelContextWindow, defaultModelMaxTokens } from './model-provider-schema.js'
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

/**
 * The price pi multiplies a request by. Zeros for a model the user never priced, which is what makes
 * pi report no cost at all rather than a free one — the chat shows an amount only when there is one.
 *
 * The unit is US dollars per million tokens, which is what the form collects; a cache rate left
 * empty falls back to the input rate, the most common arrangement and the one that does not
 * silently price a cached hit at zero.
 */
const costOf = (model: ModelDefinition): ModelCost => {
  const rates = model.cost
  const input = rates?.input ?? 0

  return {
    input,
    output: rates?.output ?? 0,
    cacheRead: rates?.cacheRead ?? input,
    cacheWrite: rates?.cacheWrite ?? input,
  }
}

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

  // Without a map entry pi treats `max` as unsupported and clamps it to `high`, which is exactly
  // what a model without the tier should get — including a session that still carries the level.
  const wireMax = thinkingLevels.includes('max') ? maxThinkingLevel(provider.protocol) : undefined

  // `null` is pi's own spelling of "this level is unsupported", and `off` is one of its levels: a
  // model whose declaration carries no `off` is registered with `off: null`, so pi refuses to send
  // a disable flag even for a request that still asks for it.
  const thinkingLevelMap: ThinkingLevelMap = {
    ...(wireMax ? { max: wireMax } : {}),
    ...(reasoning && !thinkingLevels.includes('off') ? { off: null } : {}),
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
    input: ['text'] as ModelInputModality[],
    cost: costOf(model),
    reasoning,
    contextWindow: model.contextWindow ?? defaultModelContextWindow,
    maxTokens: model.maxTokens ?? defaultModelMaxTokens,
    // pi merges the level's object into the request body only when that level is requested, so
    // `off` entries are the one thing that can reach an endpoint pi does not recognize
    ...(thinkingParams ? { samplingParamsByThinkingLevel: thinkingParams } : {}),
    ...(Object.keys(thinkingLevelMap).length > 0 ? { thinkingLevelMap } : {}),
  }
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
