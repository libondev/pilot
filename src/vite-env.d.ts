/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<{}, {}, any>
  export default component
}

type SettingsState = { value: Record<string, string>; error: string | null }

type CredentialAvailability =
  | { available: true }
  | { available: false; reason: 'missing' | 'insecure' }
type CredentialInfo = { id: string; hint: string; updatedAt: string }
type CredentialStatus = { availability: CredentialAvailability; entries: CredentialInfo[] }

type ModelProviderProtocol =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'
type ModelProviderAuth = 'api-key' | 'none'
type ModelDefinition = {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  reasoning?: boolean
}
type ModelProvider = {
  id: string
  name: string
  baseUrl: string
  protocol: ModelProviderProtocol
  auth: ModelProviderAuth
  credential?: string
  models: ModelDefinition[]
}
type ModelProvidersState = { providers: ModelProvider[]; error: string | null }
type ProviderDraft = {
  id?: string
  name: string
  baseUrl: string
  protocol: ModelProviderProtocol
  auth: ModelProviderAuth
  models: ModelDefinition[]
  apiKey?: string
  removeApiKey?: boolean
}

type ChatModelRef = { providerId: string; modelId: string }
type ChatUsage = { input: number; output: number; totalTokens: number; cost?: number }
type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  error?: string
  usage?: ChatUsage
}
type ChatSession = {
  version: 1
  id: string
  title: string
  createdAt: string
  updatedAt: string
  model: ChatModelRef
  messages: ChatMessage[]
}
type ChatSessionSummary = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  model: ChatModelRef
}
type ChatSessionState = {
  session: ChatSession
  streaming: boolean
  partial: string
  error: string | null
}
type ModelChoice = {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  available: boolean
  keyless: boolean
}
type ModelCatalog = { models: ModelChoice[]; error: string | null }
type ChatEvent =
  | { type: 'state'; state: ChatSessionState }
  | { type: 'delta'; sessionId: string; text: string }
  | { type: 'sessions'; sessions: ChatSessionSummary[] }

interface Window {
  electronAPI: {
    setChromeColors: (colors: { backgroundColor: string; symbolColor: string }) => void
    cli: {
      status: () => Promise<boolean>
      install: () => Promise<void>
      uninstall: () => Promise<void>
    }
    settings: {
      get: () => Promise<SettingsState>
      update: (patch: Record<string, string | null>) => Promise<void>
      onChange: (callback: (state: SettingsState) => void) => () => void
    }
    credentials: {
      status: () => Promise<CredentialStatus>
      set: (credentialId: string, apiKey: string) => Promise<CredentialInfo>
      delete: (credentialId: string) => Promise<boolean>
      verify: (credentialId: string) => Promise<boolean>
    }
    models: {
      get: () => Promise<ModelProvidersState>
      save: (draft: ProviderDraft) => Promise<ModelProvidersState>
      delete: (id: string) => Promise<ModelProvidersState>
      onChange: (callback: (state: ModelProvidersState) => void) => () => void
    }
    chat: {
      list: () => Promise<ChatSessionSummary[]>
      catalog: () => Promise<ModelCatalog>
      create: (model: ChatModelRef) => Promise<ChatSessionState>
      get: (id: string) => Promise<ChatSessionState | null>
      send: (id: string, text: string) => Promise<ChatSessionState>
      abort: (id: string) => Promise<boolean>
      setModel: (id: string, model: ChatModelRef) => Promise<ChatSessionState>
      delete: (id: string) => Promise<void>
      onEvent: (callback: (event: ChatEvent) => void) => () => void
    }
  }
}
