// Types and validation shared by the renderer and the main process. Keep this file free of Node
// imports: the renderer bundles it, and it has no Node runtime to resolve them against.
import type { ChatThinkingLevel } from '../chat/chat.js'
import { chatThinkingLevels } from '../chat/chat.js'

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

/**
 * Arbitrary request-body parameters injected per thinking level on an `openai-completions`
 * endpoint. pi merges them into the body last, so they also override named fields: an endpoint
 * whose docs say `thinking: {"type": "disabled"}` gets exactly that as the `off` entry.
 */
/**
 * The levels a thinking configuration can name. One scale for the whole app: a session's effort and
 * a provider's per-level request parameters are indexed by the same four values, so the list is
 * declared once (in shared/chat/chat.ts) and reused here.
 */
export const thinkingParamLevels = chatThinkingLevels

export type ThinkingParamLevel = ChatThinkingLevel

export type ProviderThinkingParams = Partial<Record<ThinkingParamLevel, Record<string, unknown>>>

/**
 * A model's own name and wire value for one stop. The level id stays the one the app orders,
 * clamps and stores by, so an endpoint that spells its top tier "ultra" renames `max` rather than
 * adding a tier pi-ai has no level for.
 */
export type ThinkingLevelAlias = {
  /** Label in the effort slider; absent keeps the built-in text. */
  label?: string
  /** Value sent for this stop; absent keeps the protocol's default mapping. */
  wire?: string
}

export type ThinkingLevelAliases = Partial<Record<ChatThinkingLevel, ThinkingLevelAlias>>

/** What a model without a declared window is measured against, in the chat and in the request. */
export const defaultModelContextWindow = 128_000

/** What a model without a declared output budget may produce per reply. */
export const defaultModelMaxTokens = 8_192

export type ModelDefinition = {
  /** Model id sent to the provider, for example "deepseek-chat". */
  id: string
  /** Optional label for the UI; the id is shown when this is absent. */
  name?: string
  /** Context budget used by the agent; defaults to `defaultModelContextWindow` when unset. */
  contextWindow?: number
  /** Maximum output tokens; defaults to `defaultModelMaxTokens` when unset. */
  maxTokens?: number
  /**
   * The thinking stops the model offers in the chat, in scale order. `off` ahead of the tiers means
   * the endpoint accepts being switched off, which is what puts that stop in the chat's effort
   * slider. Absent or empty is a model that cannot think: the chat hides the slider entirely. `max`
   * is the tier past `high` (Anthropic's `max` effort, OpenAI's `xhigh`) — an endpoint that cannot
   * express it gets `high` instead. Readonly because the list is replaced, never edited in place.
   */
  thinkingLevels?: readonly ChatThinkingLevel[]
  /**
   * Per-stop overrides, keyed by a level the model declared above: the name the slider shows and
   * the value the request carries. Only the wire value is new capability — pi-ai has no level for
   * "ultra", so an endpoint that wants it gets it by renaming `max`.
   */
  thinkingLevelAliases?: ThinkingLevelAliases
  /**
   * What the endpoint charges, in US dollars per million tokens — the unit catalogs publish and
   * users read, and the unit pi multiplies by before dividing a request's tokens into a cost.
   * Absent means the price is unknown: no amount is shown for a conversation on that model.
   */
  cost?: ModelCostRates
}

/** US dollars per million tokens. A cache rate left unset is charged at the input rate. */
export type ModelCostRates = {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

export type ModelProviderConfig = {
  name: string
  baseUrl: string
  protocol: ModelProviderProtocol
  /** `none` is for keyless local servers such as Ollama and LM Studio. */
  auth: ModelProviderAuth
  /**
   * Parameters injected into the request body for each thinking level; only read for the
   * `openai-completions` protocol. Unset falls back to endpoint auto-detection in
   * shared/providers/thinking-params.ts.
   */
  thinkingParams?: ProviderThinkingParams
  /**
   * Name of the entry in secrets.json. Absent until a key has been saved, and never inferred from
   * `id`: the field is the only thing that says where the key lives. It is an entry name, not the
   * key itself — the secret never leaves secrets.json.
   */
  credentialId?: string
  /**
   * Set to `true` to park a provider without deleting it. Absent is the normal state and means the
   * provider is on, so nothing has to be written to create an enabled one. A disabled provider keeps
   * its configuration but contributes no models to the chat and refuses new requests.
   */
  disabled?: boolean
  models: ModelDefinition[]
}

export type ModelProvider = ModelProviderConfig & { id: string }

export type ModelProvidersState = {
  providers: ModelProvider[]
  error: string | null
}

export type ProviderDraft = {
  /** Absent when creating; the main process generates a stable id. */
  id?: string
  name: string
  baseUrl: string
  protocol: ModelProviderProtocol
  auth: ModelProviderAuth
  thinkingParams?: ProviderThinkingParams
  /** Copied from the edited provider so an edit does not switch a disabled provider back on. */
  disabled?: boolean
  models: ModelDefinition[]
  /** A new key to store; blank keeps the existing one. */
  apiKey?: string
  /** Remove the stored key instead of keeping it. */
  removeApiKey?: boolean
}

export const isModelProviderProtocol = (value: unknown): value is ModelProviderProtocol =>
  typeof value === 'string' && (providerProtocols as readonly string[]).includes(value)

export const isModelProviderAuth = (value: unknown): value is ModelProviderAuth =>
  typeof value === 'string' && (providerAuthValues as readonly string[]).includes(value)

/** Valid levels as a mutable string list, for validating parsed `thinkingParams` objects. */
export const thinkingParamLevelValues = thinkingParamLevels as readonly string[]
