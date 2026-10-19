// Types and validation shared by the renderer and the main process. Keep this file free of Node
// imports: the settings UI bundles it, and pulling node:fs into the renderer trips its CSP.
export const providerProtocols = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
] as const

export type ModelProviderProtocol = (typeof providerProtocols)[number]

export const defaultProviderProtocol: ModelProviderProtocol = 'openai-completions'

// Values written by earlier builds. They are normalized when a models.json is read, so an existing
// file keeps working without a manual edit.
export const legacyProviderProtocols: Record<string, ModelProviderProtocol> = {
  'openai-compatible': 'openai-completions',
  anthropic: 'anthropic-messages',
  google: 'google-generative-ai',
}

export const providerAuthValues = ['api-key', 'none'] as const

export type ModelProviderAuth = (typeof providerAuthValues)[number]

export const defaultProviderAuth: ModelProviderAuth = 'api-key'

export type ModelDefinition = {
  /** Model id sent to the provider, for example "deepseek-chat". */
  id: string
  /** Optional label for the UI; the id is shown when this is absent. */
  name?: string
  /** Context budget used by the agent; defaults to 128k when unset. */
  contextWindow?: number
  /** Maximum output tokens; defaults to 8k when unset. */
  maxTokens?: number
  /** Whether the model emits reasoning/thinking tokens. */
  reasoning?: boolean
}

export type ModelProviderConfig = {
  name: string
  baseUrl: string
  protocol: ModelProviderProtocol
  /** `none` is for keyless local servers such as Ollama and LM Studio. */
  auth: ModelProviderAuth
  /** Id of the entry in secrets.json; absent until a key has been saved. */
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
  models: ModelDefinition[]
  /** A new key to store; blank keeps the existing one. */
  apiKey?: string
  /** Remove the stored key instead of keeping it. */
  removeApiKey?: boolean
}

export const isModelProviderProtocol = (value: unknown): value is ModelProviderProtocol =>
  typeof value === 'string' && (providerProtocols as readonly string[]).includes(value)

export const normalizeProviderProtocol = (value: unknown): ModelProviderProtocol | undefined => {
  if (isModelProviderProtocol(value)) {
    return value
  }

  if (typeof value === 'string' && value in legacyProviderProtocols) {
    return legacyProviderProtocols[value]
  }

  return undefined
}

export const isModelProviderAuth = (value: unknown): value is ModelProviderAuth =>
  typeof value === 'string' && (providerAuthValues as readonly string[]).includes(value)
