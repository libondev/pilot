import type {
  ChatEvent,
  ChatModelRef,
  ChatSessionState,
  ChatSessionSummary,
  ModelCatalog,
} from '../../shared/chat.js'
import { computed, readonly, ref } from 'vue'
import { AppError } from '../../shared/app-error.js'
import { errorText } from '../i18n/errors.js'

// The renderer receives message text and metadata only. Keys are resolved in the main process and
// never cross this API.
const api = window.electronAPI as Window['electronAPI'] | undefined

const sessions = ref<ChatSessionSummary[]>([])
const active = ref<ChatSessionState | null>(null)
const partial = ref('')
const streaming = ref(false)
const error = ref('')
const catalog = ref<ModelCatalog>({ models: [], error: null })
const loading = ref(false)
const catalogLoading = ref(false)

export const chatSessions = readonly(sessions)
export const activeChat = readonly(active)
export const chatPartial = readonly(partial)
export const chatStreaming = readonly(streaming)
export const chatError = readonly(error)
export const chatCatalog = readonly(catalog)
export const chatLoading = readonly(loading)
export const chatCatalogLoading = readonly(catalogLoading)

const applyState = (state: ChatSessionState) => {
  active.value = state
  streaming.value = state.streaming
  partial.value = state.partial
  error.value = state.error ? errorText(state.error) : ''
}

const handleEvent = (event: ChatEvent) => {
  if (event.type === 'sessions') {
    sessions.value = event.sessions
    return
  }

  if (event.type === 'state') {
    if (active.value?.session.id === event.state.session.id) {
      applyState(event.state)
    }

    return
  }

  if (event.type === 'delta' && active.value?.session.id === event.sessionId) {
    partial.value = event.text
  }
}

let subscribed = false

const subscribe = () => {
  if (subscribed || !api) {
    return
  }

  subscribed = true
  api.chat.onEvent(handleEvent)
}

export const refreshChatSessions = async () => {
  if (!api) {
    return
  }

  try {
    sessions.value = await api.chat.list()
  } catch (cause) {
    error.value = errorText(cause)
  }
}

export const refreshChatCatalog = async () => {
  if (!api) {
    return
  }

  catalogLoading.value = true

  try {
    catalog.value = await api.chat.catalog()
  } catch (cause) {
    catalog.value = { models: [], error: errorText(cause) }
  } finally {
    catalogLoading.value = false
  }
}

export const initChat = async () => {
  subscribe()
  await Promise.all([refreshChatSessions(), refreshChatCatalog()])
}

export const createChat = async (model: ChatModelRef) => {
  if (!api) {
    return null
  }

  try {
    const state = await api.chat.create(model)
    applyState(state)
    await refreshChatSessions()

    return state.session.id
  } catch (cause) {
    error.value = errorText(cause)

    return null
  }
}

export const openChat = async (id: string) => {
  if (!api) {
    return
  }

  loading.value = true

  try {
    const state = await api.chat.get(id)

    if (state) {
      applyState(state)
    } else {
      active.value = null
      streaming.value = false
      partial.value = ''
      error.value = errorText(new AppError('chat.notFound'))
    }
  } catch (cause) {
    active.value = null
    error.value = errorText(cause)
  } finally {
    loading.value = false
  }
}

export const sendChat = async (text: string) => {
  const session = active.value?.session

  if (!api || !session || streaming.value || !text.trim()) {
    return
  }

  streaming.value = true
  partial.value = ''
  error.value = ''

  try {
    applyState(await api.chat.send(session.id, text))
  } catch (cause) {
    streaming.value = false
    partial.value = ''
    error.value = errorText(cause)
  }
}

export const abortChat = async () => {
  const session = active.value?.session

  if (!api || !session) {
    return
  }

  try {
    await api.chat.abort(session.id)
  } catch (cause) {
    error.value = errorText(cause)
  }
}

export const setChatModel = async (model: ChatModelRef) => {
  const session = active.value?.session

  if (!api || !session || streaming.value) {
    return
  }

  try {
    applyState(await api.chat.setModel(session.id, model))
  } catch (cause) {
    error.value = errorText(cause)
  }
}

export const deleteChat = async (id: string) => {
  if (!api) {
    return
  }

  try {
    await api.chat.delete(id)

    if (active.value?.session.id === id) {
      active.value = null
      streaming.value = false
      partial.value = ''
      error.value = ''
    }

    await refreshChatSessions()
  } catch (cause) {
    error.value = errorText(cause)
    throw cause
  }
}

export const availableModels = computed(() =>
  catalog.value.models.filter((model) => model.available),
)

export const chatModelOptions = computed(() =>
  availableModels.value.map((model) => ({
    value: JSON.stringify([model.providerId, model.modelId]),
    label: `${model.providerName} · ${model.modelName}`,
  })),
)

export const currentModelValue = computed(() => {
  const model = active.value?.session.model

  return model ? JSON.stringify([model.providerId, model.modelId]) : ''
})

export const parseModelValue = (value: unknown): ChatModelRef | null => {
  if (typeof value !== 'string') {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(value)

    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return { providerId: parsed[0], modelId: parsed[1] }
    }
  } catch {
    return null
  }

  return null
}
