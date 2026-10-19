/** A provider/model pair saved on a chat. */
export type ChatModelRef = {
  providerId: string
  modelId: string
}

export type ChatRole = 'user' | 'assistant'

export type ChatUsage = {
  input: number
  output: number
  totalTokens: number
  cost?: number
}

export type ChatMessage = {
  id: string
  role: ChatRole
  content: string
  createdAt: string
  /** A localized coded error string, set when this assistant turn failed. */
  error?: string
  usage?: ChatUsage
}

export type ChatSession = {
  version: 1
  id: string
  title: string
  createdAt: string
  updatedAt: string
  model: ChatModelRef
  messages: ChatMessage[]
}

export type ChatSessionSummary = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  model: ChatModelRef
}

export type ChatSessionState = {
  session: ChatSession
  streaming: boolean
  /** Assistant text accumulated for the run currently in flight. */
  partial: string
  /** Run-level failure, already coded for the renderer's error translator. */
  error: string | null
}

export type ModelChoice = {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  available: boolean
  keyless: boolean
}

export type ModelCatalog = {
  models: ModelChoice[]
  error: string | null
}

export type ChatEvent =
  | { type: 'state'; state: ChatSessionState }
  | { type: 'delta'; sessionId: string; text: string }
  | { type: 'sessions'; sessions: ChatSessionSummary[] }
