// Types and validation shared by the renderer and the main process. Keep this file free of Node
// imports: the renderer bundles it, and it has no Node runtime to resolve them against.
import type { ChatThinkingLevel } from '../chat/chat.js'
import type { ModelCostRates, ModelModalities } from './model-catalog.js'

export const providerProtocols = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
] as const

export type ModelProviderProtocol = (typeof providerProtocols)[number]

export const defaultProviderProtocol: ModelProviderProtocol = 'openai-completions'

export const providerAuthValues = ['api-key', 'none'] as const

export type ModelProviderAuth = (typeof providerAuthValues)[number]

export const defaultProviderAuth: ModelProviderAuth = 'api-key'

/** Placeholder passed to OpenAI-compatible SDKs for `auth: 'none'` local servers; not a real secret. */
export const keylessApiKeyPlaceholder = 'pilot-keyless'

/** Extra headers sent with every request to a provider; a header here wins over its protocol default. */
export type ProviderHeaders = Record<string, string>

/** A model's own name and wire value for one stop; the level id stays the one the app orders by. */
type ThinkingLevelAlias = {
  /** Label in the effort slider; absent keeps the built-in text. */
  label?: string
  /** Value sent for this stop; absent keeps the protocol's default mapping. */
  wire?: string
}

export type ThinkingLevelAliases = Partial<Record<ChatThinkingLevel, ThinkingLevelAlias>>

/** What a model without a declared window is measured against. */
export const defaultModelContextWindow = 128_000

/** What a model without a declared output budget may produce per reply. */
export const defaultModelMaxTokens = 8_192

/** The pair a saved model runs with everywhere; a missing figure is a gap in the file, not a limit. */
export const modelLimitsOf = (model: { contextWindow?: number; maxTokens?: number }) => ({
  contextWindow: model.contextWindow ?? defaultModelContextWindow,
  maxTokens: model.maxTokens ?? defaultModelMaxTokens,
})

/** The modalities a request can carry; a catalog entry may name more, but only these reach a request. */
const requestModalities = ['text', 'image'] as const

type RequestModality = (typeof requestModalities)[number]

export const isRequestModality = (value: unknown): value is RequestModality =>
  typeof value === 'string' && (requestModalities as readonly string[]).includes(value)

/** What a model whose input was never recorded is assumed to accept. */
export const defaultModelInput: readonly RequestModality[] = requestModalities

/**
 * The image wire protocols implemented: OpenAI's `POST <baseUrl>/images/generations` (and
 * `/images/edits` with reference images), Gemini's `POST <baseUrl>/models/{model}:generateContent`,
 * OpenRouter's chat completion or `POST <baseUrl>/images`, pi's `POST <baseUrl>/image`, and
 * Stable Diffusion WebUI / Forge's `POST <baseUrl>/sdapi/v1/txt2img` (and `img2img`).
 */
export const modelImageApis = [
  'openai-images',
  'google-images',
  'openrouter-chat-images',
  'openrouter-images',
  'pi-image',
  'sd-webui',
] as const

export type ModelImageApi = (typeof modelImageApis)[number]

/** What a provider or model gets when it names none: the OpenAI-style endpoint most gateways copy. */
export const defaultImageApi: ModelImageApi = 'openai-images'

/** Default image API per wire protocol; adding a protocol requires declaring its fallback here. */
const defaultImageApiByProtocol: Record<ModelProviderProtocol, ModelImageApi> = {
  'openai-completions': 'openai-images',
  'openai-responses': 'openai-images',
  'anthropic-messages': 'openai-images',
  'google-generative-ai': 'google-images',
}

/** Protocol-aware fallback: Gemini endpoints speak their native `generateContent` image API. */
export const defaultImageApiFor = (protocol: ModelProviderProtocol): ModelImageApi =>
  defaultImageApiByProtocol[protocol]

export const isModelImageApi = (value: unknown): value is ModelImageApi =>
  typeof value === 'string' && (modelImageApis as readonly string[]).includes(value)

/** Where each image API posts; the settings row names the wire protocol this way. */
export const imageApiPaths: Record<ModelImageApi, string> = {
  'openai-images': '/images/generations',
  'google-images': '/models/{model}:generateContent',
  'openrouter-chat-images': '/chat/completions',
  'openrouter-images': '/images',
  'pi-image': '/image',
  'sd-webui': '/sdapi/v1/txt2img',
}

/** The classifier wire protocols implemented by `@earendil-works/pi-ai`. */
export const modelDecisionApis = [
  'openai-decisions',
  'google-decisions',
  'typesafe-system-one',
  'cloudflare-workers-ai-system-one',
  'llama-cpp-classify',
  'pi-decision',
] as const

export type ModelDecisionApi = (typeof modelDecisionApis)[number]

export const defaultDecisionApi: ModelDecisionApi = 'openai-decisions'

export const isModelDecisionApi = (value: unknown): value is ModelDecisionApi =>
  typeof value === 'string' && (modelDecisionApis as readonly string[]).includes(value)

/** Where each decision API posts; the settings row names the wire protocol this way. */
export const decisionApiPaths: Record<ModelDecisionApi, string> = {
  'openai-decisions': '/decisions',
  'google-decisions': '/decisions',
  'typesafe-system-one': '/systemone',
  'cloudflare-workers-ai-system-one': '/run',
  'llama-cpp-classify': '/completion',
  'pi-decision': '/decision',
}

export const hostnameOf = (url: string | undefined): string => {
  if (!url) {
    return ''
  }

  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** Host/model/protocol-aware fallback when neither the model nor provider names a decision API. */
export const defaultDecisionApiFor = (
  baseUrl: string,
  modelId?: string,
  protocol?: ModelProviderProtocol,
): ModelDecisionApi => {
  const host = hostnameOf(baseUrl)

  if (host.includes('cloudflare.com')) {
    return 'cloudflare-workers-ai-system-one'
  }

  if (
    host.includes('typesafe.ai') ||
    host.includes('openrouter.ai') ||
    modelId?.includes('system-one')
  ) {
    return 'typesafe-system-one'
  }

  if (protocol === 'google-generative-ai' || host.includes('googleapis.com')) {
    return 'google-decisions'
  }

  return defaultDecisionApi
}

/** The purposes a model can serve; a model may carry several, e.g. chat and image. */
export const modelRoles = ['chat', 'image', 'decision'] as const

export type ModelRole = (typeof modelRoles)[number]

export const isModelRole = (value: unknown): value is ModelRole =>
  typeof value === 'string' && (modelRoles as readonly string[]).includes(value)

const defaultModelRoles: readonly ModelRole[] = ['chat']

export const modelRolesOf = (model: { roles?: readonly ModelRole[] }): readonly ModelRole[] =>
  model.roles?.length ? model.roles : defaultModelRoles

export const modelHasRole = (model: { roles?: readonly ModelRole[] }, role: ModelRole): boolean =>
  modelRolesOf(model).includes(role)

/** Context windows apply to chat and decision models; image-only models do not use one. */
export const modelUsesContextWindow = (model: { roles?: readonly ModelRole[] }): boolean => {
  const roles = modelRolesOf(model)

  return roles.includes('chat') || roles.includes('decision')
}

/** Output token limits apply only to chat models; decision and image-only models emit no text stream. */
export const modelUsesMaxTokens = (model: { roles?: readonly ModelRole[] }): boolean =>
  modelHasRole(model, 'chat')

export type ModelDefinition = {
  id: string
  name?: string
  /** Defaults to `defaultModelContextWindow` when unset. */
  contextWindow?: number
  maxTokens?: number
  /** USD per million tokens. Absent means no known price, which the runtime reads as zero. */
  cost?: ModelCostRates
  /**
   * The roles the model serves, in `modelRoles` order; absent means `['chat']`. A model carrying
   * both `chat` and `image` joins both lists.
   */
  roles?: readonly ModelRole[]
  /** Which image API answers; absent uses the provider's, and then `openai-images`. */
  imageApi?: ModelImageApi
  /** Which decision API answers; absent uses the provider's, then host/model detection. */
  decisionApi?: ModelDecisionApi
  /**
   * The thinking stops the model offers in scale order. `off` present means the endpoint can be
   * switched off; absent or empty hides the slider. `max` is the tier past `high`.
   */
  thinkingLevels?: readonly ChatThinkingLevel[]
  /** Per-stop overrides keyed by a declared level: the slider's name and the request's value. */
  thinkingLevelAliases?: ThinkingLevelAliases
  /**
   * The stop a request sends when the effort is `default`, as the endpoint's own listing declared it.
   * Absent means the endpoint named none, and `default` keeps sending no level at all.
   */
  defaultThinkingLevel?: ChatThinkingLevel
  /** The catalog's modality object, stored as read; absent keeps the permissive pair. */
  modalities?: ModelModalities
}

export type ModelProviderConfig = {
  name: string
  baseUrl: string
  protocol: ModelProviderProtocol
  /** `none` is for keyless local servers such as Ollama and LM Studio. */
  auth: ModelProviderAuth
  /** Written to providers.json as given; tenant or version headers live here. */
  headers?: ProviderHeaders
  /** The provider's website, opened from the settings list; absent when none was given. */
  website?: string
  /** The image API its image models speak unless a model overrides it; absent means `openai-images`. */
  imageApi?: ModelImageApi
  /** The decision API its decision models speak unless a model overrides it. */
  decisionApi?: ModelDecisionApi
  /** Name of the entry in secrets.json, not the key itself; never inferred from `id`. */
  credentialId?: string
  /** `true` parks the provider without deleting it; absent means enabled. */
  disabled?: boolean
  models: ModelDefinition[]
}

export type ModelProvider = ModelProviderConfig & { id: string }

export type ModelProvidersState = {
  providers: ModelProvider[]
  error: string | null
}

/** A failure carries the provider's own status and sentence, kept as the provider sent them. */
export type ModelProviderTestResult =
  | { ok: true; model: string; ms: number }
  | { ok: false; message: string }

export type RemoteModel = {
  id: string
  name?: string
  /** Context window in tokens, as the listing declares it; absent admits the catalog's figure. */
  contextWindow?: number
  /** Largest reply in tokens, as the listing declares it; absent admits the catalog's figure. */
  maxTokens?: number
  /** USD per million tokens. */
  cost?: ModelCostRates
  /** Input/output modalities declared by the listing; absent admits the catalog's values. */
  modalities?: ModelModalities
  /** Roles inferred from the listing's declared type or generation methods. */
  roles?: readonly ModelRole[]
  /** The level the endpoint says it thinks at by default; absent when the listing does not say. */
  defaultThinkingLevel?: ChatThinkingLevel
  /** The stops the endpoint declares it accepts; empty or absent when it declared none. */
  thinkingLevels?: readonly ChatThinkingLevel[]
}

export type ModelProviderListResult =
  | { ok: true; models: RemoteModel[] }
  | { ok: false; message: string }

export type ModelListRequest = {
  /** The saved provider whose key signs the request when `apiKey` is blank. */
  providerId?: string
  baseUrl: string
  protocol: ModelProviderProtocol
  auth: ModelProviderAuth
  headers?: ProviderHeaders
  /** A key typed into the form and not saved yet. */
  apiKey?: string
  /** A pending removal: the stored key must not be used instead. */
  removeApiKey?: boolean
}

export type ProviderDraft = {
  /** Absent when creating; the main process generates a stable id. */
  id?: string
  name: string
  baseUrl: string
  protocol: ModelProviderProtocol
  auth: ModelProviderAuth
  /** The image API this provider's image models speak; the editor always writes one. */
  imageApi?: ModelImageApi
  /** The decision API this provider's decision models speak when unset on a model. */
  decisionApi?: ModelDecisionApi
  headers?: ProviderHeaders
  website?: string
  /** Copied from the edited provider so an edit does not switch a disabled provider back on. */
  disabled?: boolean
  models: ModelDefinition[]
  /** A new key to store; blank keeps the existing one. */
  apiKey?: string
  removeApiKey?: boolean
}

export const isModelProviderProtocol = (value: unknown): value is ModelProviderProtocol =>
  typeof value === 'string' && (providerProtocols as readonly string[]).includes(value)

export const isModelProviderAuth = (value: unknown): value is ModelProviderAuth =>
  typeof value === 'string' && (providerAuthValues as readonly string[]).includes(value)
