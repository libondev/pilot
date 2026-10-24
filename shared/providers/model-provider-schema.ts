// Types and validation shared by the renderer and the main process. Keep this file free of Node
// imports: the renderer bundles it, and it has no Node runtime to resolve them against.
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
export const thinkingParamLevels = ['off', 'low', 'medium', 'high'] as const

export type ThinkingParamLevel = (typeof thinkingParamLevels)[number]

export type ProviderThinkingParams = Partial<Record<ThinkingParamLevel, Record<string, unknown>>>

export type ModelDefinition = {
  /** Model id sent to the provider, for example "deepseek-chat". */
  id: string
  /** Optional label for the UI; the id is shown when this is absent. */
  name?: string
  /** Context budget used by the agent; defaults to 128k when unset. */
  contextWindow?: number
  /** Maximum output tokens; defaults to 8k when unset. */
  maxTokens?: number
  /** Whether the model can think at all: the chat only offers a thinking level when it is set. */
  reasoning?: boolean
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
   * `id`: the field is the only thing that says where the key lives.
   */
  credential?: string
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
