import type {
  ChatContainer,
  ChatEvent,
  ChatModelRef,
  ChatPart,
  ChatSessionState,
  ChatSessionSummary,
  ChatThinkingLevel,
  ModelCatalog,
} from '../../shared/chat/chat.js'
import { computed, readonly, ref } from 'vue'
import { defaultChatContainerId, defaultChatThinkingLevel } from '../../shared/chat/chat.js'
import { AppError } from '../../shared/core/app-error.js'
import { errorText } from '../i18n/errors.js'
import { plain } from '../ipc/plain.js'
import { appSettings, setSetting } from './use-app-settings.js'

// The renderer receives message text and metadata only. Keys are resolved in the main process and
// never cross this API.
const api = window.electronAPI as Window['electronAPI'] | undefined

const sessions = ref<ChatSessionSummary[]>([])
const containers = ref<ChatContainer[]>([])
// One source for the open conversation: `streaming`, `partial` and the run error are fields of this
// state, so a delta and a state event cannot leave two copies of the same fact disagreeing.
const active = ref<ChatSessionState | null>(null)
// A draft is a conversation with no stored session yet: `active` holds a synthesised state and this
// flag decides whether the first message creates the session or appends to one.
const activeDraft = ref(false)
// The unsent text of the open conversation, kept per conversation id in the main process.
const composer = ref('')
// A failure of the call itself (transport, IPC) rather than of the run; the run reports its own error
// inside `active`.
const requestError = ref('')
const catalog = ref<ModelCatalog>({ models: [], error: null })
const loading = ref(false)
const catalogLoading = ref(false)

/** The sidebar's main list. Archived conversations are exported separately, not dropped. */
export const chatSessions = computed(() => sessions.value.filter((session) => !session.archived))
export const archivedChatSessions = computed(() =>
  sessions.value.filter((session) => session.archived),
)
export const chatContainers = computed<readonly ChatContainer[]>(() => containers.value)
export const activeChat = readonly(active)
export const chatPartial = computed(() => active.value?.partial ?? '')
export const chatParts = computed<readonly ChatPart[]>(() => active.value?.parts ?? [])
export const chatEffort = computed<ChatThinkingLevel>(
  () => active.value?.session.effort ?? defaultChatThinkingLevel,
)
export const chatStreaming = computed(() => active.value?.streaming ?? false)
export const chatError = computed(() =>
  active.value?.error ? errorText(active.value.error) : requestError.value,
)
export const chatCatalog = readonly(catalog)
export const chatLoading = readonly(loading)
export const chatCatalogLoading = readonly(catalogLoading)

// --- unsent text ---------------------------------------------------------------------------------
// One debounce for the whole app: only one conversation is open at a time, and the id is captured
// when the text is queued so a pending save can never land on the conversation the user just
// switched to.
const draftSaveDelayMs = 400

let pendingSave: { id: string; text: string } | undefined
let saveTimer: ReturnType<typeof setTimeout> | undefined

/** Drops the queued save and hands it back, so the caller decides whether it still lands. */
const takePendingSave = () => {
  if (saveTimer !== undefined) {
    clearTimeout(saveTimer)
    saveTimer = undefined
  }

  const save = pendingSave
  pendingSave = undefined

  return save
}

const flushComposerSave = () => {
  const save = takePendingSave()

  if (!save || !api) {
    return
  }

  // A failed save is not worth interrupting typing for: the text is still in the box, and the next
  // keystroke queues another attempt.
  void api.chat.saveDraftText(save.id, save.text).catch(() => undefined)
}

const setComposer = (text: string) => {
  composer.value = text
  const state = active.value

  // A draft without a model has no row yet, so there is nothing to save the text against
  if (!state || (activeDraft.value && !state.session.model)) {
    return
  }

  const id = state.session.id
  pendingSave = { id, text }

  if (saveTimer !== undefined) {
    clearTimeout(saveTimer)
  }

  saveTimer = setTimeout(flushComposerSave, draftSaveDelayMs)
}

/** Two-way binding for the message box: reading gives the open conversation's unsent text. */
export const chatComposer = computed({
  get: () => composer.value,
  set: setComposer,
})

// The run's parts arrive one by one; a part that is already there is replaced, which is what lets a
// finished thinking block or tool result land on the card the stream created.
const withPart = (state: ChatSessionState, part: ChatPart): ChatSessionState => ({
  ...state,
  parts: state.parts.some((entry) => entry.id === part.id)
    ? state.parts.map((entry) => (entry.id === part.id ? part : entry))
    : [...state.parts, part],
})

const handleEvent = (event: ChatEvent) => {
  if (event.type === 'sessions') {
    sessions.value = event.sessions
    return
  }

  if (event.type === 'containers') {
    containers.value = event.containers
    return
  }

  if (event.type === 'state') {
    const shown = active.value?.session.id === event.state.session.id
    // The run of the conversation on screen just ended: the view that rendered the reply is the one
    // report that cannot be stale, so it clears the mark the main process may have missed.
    const ended = shown && active.value?.streaming === true && !event.state.streaming

    if (shown) {
      active.value = event.state
    }

    if (ended) {
      void api?.chat.markRead(event.state.session.id).catch(() => undefined)
    }

    return
  }

  const state = active.value

  if (!state || state.session.id !== event.sessionId) {
    return
  }

  if (event.type === 'part') {
    active.value = withPart(state, event.part)
    return
  }

  // A delta carries one chunk, so it is appended rather than replacing the accumulated text. The
  // next state event re-sends the authoritative run, so a chunk that arrives out of order is
  // corrected instead of corrupting the bubble.
  if (event.type === 'delta') {
    active.value = {
      ...state,
      parts: state.parts.map((part) =>
        part.id === event.partId && part.type !== 'tool'
          ? { ...part, text: part.text + event.delta }
          : part,
      ),
      partial: state.parts.some((part) => part.id === event.partId && part.type === 'text')
        ? state.partial + event.delta
        : state.partial,
    }
  }
}

let subscribed = false

const subscribe = () => {
  if (subscribed || !api) {
    return
  }

  subscribed = true
  api.chat.onEvent(handleEvent)
  // A provider edit changes the model list and which of them can think, so re-read the catalog
  api.models.onChange(() => void refreshChatCatalog())
}

const refreshChatState = async () => {
  if (!api) {
    return
  }

  try {
    const [nextSessions, nextContainers] = await Promise.all([
      api.chat.list(),
      api.chat.containers(),
    ])

    sessions.value = nextSessions
    containers.value = nextContainers
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

/** Opens the native picker; resolves to null when the user cancels. */
export const openChatContainer = async (kind: 'folder' | 'workspace') => {
  if (!api) {
    return null
  }

  try {
    const container = await api.chat.addContainer(kind)

    if (container) {
      containers.value = await api.chat.containers()
    }

    return container
  } catch (cause) {
    requestError.value = errorText(cause)

    return null
  }
}

export const removeChatContainer = async (id: string) => {
  if (!api) {
    return
  }

  try {
    await api.chat.removeContainer(id)
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

export const renameChatContainer = async (id: string, name: string) => {
  if (!api) {
    return
  }

  try {
    await api.chat.renameContainer(id, name)
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

export const renameChatSession = async (id: string, title: string) => {
  if (!api) {
    return
  }

  try {
    await api.chat.renameSession(id, title)
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

const refreshChatCatalog = async () => {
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

/** Runs once, before the app mounts, so every page reads the same lists and one subscription. */
export const initChat = async () => {
  subscribe()
  await Promise.all([refreshChatState(), refreshChatCatalog()])
}

/** Reports which conversation is on screen; a reply that finishes while it is open counts as read. */
export const setActiveChat = (id: string | null) => api?.chat.setActive(id)

// Opening is asynchronous, so a slow reply may arrive after the user has already switched away. The
// newest open wins: a late reply must not replace the conversation the user is actually looking at.
let openGeneration = 0

/**
 * The remembered model outlives the provider it names, so one that is no longer configured is dropped
 * here rather than failing the first message. A model that exists but lost its key still comes back.
 */
const rememberedChatModel = (): ChatModelRef | null => {
  const remembered = parseModelValue(appSettings.value.chatModel)

  return remembered &&
    catalog.value.models.some(
      (model) => model.providerId === remembered.providerId && model.modelId === remembered.modelId,
    )
    ? remembered
    : null
}

/** A model keeps the level it was last given, because its levels are not the other model's levels. */
const rememberedChatEffort = (model: ChatModelRef | null): ChatThinkingLevel =>
  (model ? appSettings.value.chatEfforts[modelValueOf(model)] : undefined) ??
  defaultChatThinkingLevel

const rememberChatEffort = (model: ChatModelRef, effort: ChatThinkingLevel) => {
  // A new object, so nothing reactive reaches the IPC clone
  void setSetting('chatEfforts', {
    ...appSettings.value.chatEfforts,
    [modelValueOf(model)]: effort,
  })
}

/**
 * Opens the empty conversation the index page shows. It lives only in the renderer: nothing is
 * written, and the session is created by its first message, so opening one leaves nothing behind.
 */
export const openDraft = (containerId: string = defaultChatContainerId) => {
  flushComposerSave()

  const now = new Date().toISOString()
  const model = rememberedChatModel()

  openGeneration += 1
  loading.value = false
  requestError.value = ''
  activeDraft.value = true
  setActiveChat(null)
  active.value = {
    session: {
      version: 1,
      id: crypto.randomUUID(),
      containerId,
      title: '',
      createdAt: now,
      updatedAt: now,
      model,
      effort: rememberedChatEffort(model),
      messages: [],
    },
    streaming: false,
    partial: '',
    parts: [],
    error: null,
  }
  composer.value = ''
}

export const openChat = async (id: string) => {
  if (!api) {
    return
  }

  // Whatever is in the box belongs to the conversation being left
  flushComposerSave()

  const generation = (openGeneration += 1)

  loading.value = true
  requestError.value = ''

  try {
    const [state, draft] = await Promise.all([api.chat.get(id), api.chat.draft(id)])

    if (generation !== openGeneration) {
      return
    }

    setActiveChat(id)

    if (state) {
      active.value = state
      activeDraft.value = false
      // Being on screen is the read receipt; the dot clears now rather than on the next open
      void api.chat.markRead(id).catch(() => undefined)
    } else if (draft?.model) {
      // A draft has no stored session, so the state is built from the two things that do exist
      active.value = {
        session: {
          version: 1,
          id,
          containerId: draft.containerId,
          title: '',
          createdAt: draft.createdAt,
          updatedAt: draft.updatedAt,
          model: draft.model,
          effort: rememberedChatEffort(draft.model),
          messages: [],
        },
        streaming: false,
        partial: '',
        parts: [],
        error: null,
      }
      activeDraft.value = true
    } else {
      active.value = null
      activeDraft.value = false
      requestError.value = errorText(new AppError('chat.notFound'))
    }

    composer.value = draft?.text ?? ''
  } catch (cause) {
    if (generation === openGeneration) {
      active.value = null
      activeDraft.value = false
      composer.value = ''
      requestError.value = errorText(cause)
    }
  } finally {
    if (generation === openGeneration) {
      loading.value = false
    }
  }
}

/** Returns the id of the conversation the message went to, or null when nothing was sent. */
export const sendChat = async (text: string) => {
  const state = active.value
  const model = state?.session.model ?? null

  // A run cannot start without a model, so a draft needs one picked before its first message
  if (!api || !state || !model || state.streaming || !text.trim()) {
    return null
  }

  requestError.value = ''
  const wasDraft = activeDraft.value

  // The box is cleared as soon as the message is on its way, and the stored copy has to go with it:
  // a queued save would write the sent text back, and the next open would show it again.
  composer.value = ''
  takePendingSave()
  void api.chat.saveDraftText(state.session.id, '').catch(() => undefined)
  active.value = { ...state, streaming: true, partial: '', parts: [], error: null }

  try {
    const snapshot = wasDraft
      ? await api.chat.start(
          state.session.id,
          state.session.containerId,
          plain(model),
          state.session.effort,
          text,
        )
      : await api.chat.send(state.session.id, text)

    activeDraft.value = false

    const current = active.value

    // The reply describes the state the run started from, so its `partial` is empty, and it can land
    // after the first delta. A run in flight only grows, which makes the longer of the two the newer
    // one; overwriting with the reply would drop the opening of the reply.
    const ahead =
      current?.session.id === snapshot.session.id &&
      (current.parts.length > snapshot.parts.length ||
        current.partial.length > snapshot.partial.length)

    active.value =
      ahead && current ? { ...snapshot, partial: current.partial, parts: current.parts } : snapshot

    return snapshot.session.id
  } catch (cause) {
    requestError.value = errorText(cause)
    active.value = state
    activeDraft.value = wasDraft
    // The text left the box and the store before the call; a failed send must not lose it
    setComposer(text)

    return null
  }
}

export const abortChat = async () => {
  const state = active.value

  if (!api || !state) {
    return
  }

  try {
    await api.chat.abort(state.session.id)
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

/** The level is local until the conversation exists: the message that starts it writes it down. */
export const setChatEffort = async (effort: ChatThinkingLevel) => {
  const state = active.value

  if (!api || !state || state.streaming) {
    return
  }

  requestError.value = ''

  try {
    if (activeDraft.value) {
      active.value = { ...state, session: { ...state.session, effort } }
    } else {
      active.value = await api.chat.setEffort(state.session.id, effort)
    }

    // Remembered per model, so switching away and back brings this level back
    if (state.session.model) {
      rememberChatEffort(state.session.model, effort)
    }
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

export const setChatModel = async (model: ChatModelRef) => {
  const state = active.value

  if (!api || !state || state.streaming) {
    return
  }

  requestError.value = ''

  try {
    const effort = rememberedChatEffort(model)

    if (activeDraft.value) {
      // Nothing about a draft is stored: the model is written by the message that starts it
      active.value = { ...state, session: { ...state.session, model, effort } }
    } else {
      active.value = await api.chat.setModel(state.session.id, plain(model))

      // Moving to a model moves to that model's level too; the session has one effort field, not one
      // per model, so it has to be written here rather than read at send time
      if (state.session.effort !== effort) {
        active.value = await api.chat.setEffort(state.session.id, effort)
      }
    }

    // Also recorded from a draft, so the next new conversation starts with the same pick
    void setSetting('chatModel', modelValueOf(model))
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

/** Hides a conversation from the sidebar without deleting its messages, or brings it back. */
export const setChatArchived = async (id: string, archived: boolean) => {
  if (!api) {
    return
  }

  try {
    if (archived) {
      await api.chat.archive(id)
    } else {
      await api.chat.unarchive(id)
    }

    requestError.value = ''
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

/** Removes the conversation and its messages. Only archived conversations offer this. */
export const deleteChat = async (id: string) => {
  if (!api) {
    return
  }

  try {
    await api.chat.deleteChat(id)
    requestError.value = ''
  } catch (cause) {
    requestError.value = errorText(cause)
  }
}

export const availableModels = computed(() =>
  catalog.value.models.filter((model) => model.available),
)

/** Only a model the provider settings mark as thinking-capable gets the effort slider. */
export const chatThinkingSupported = computed(() => {
  const ref = active.value?.session.model

  return Boolean(
    ref &&
    catalog.value.models.some(
      (model) =>
        model.providerId === ref.providerId && model.modelId === ref.modelId && model.reasoning,
    ),
  )
})

/**
 * The value a select and settings.json use for a model. Kept beside its parser so the two cannot
 * drift apart: provider ids are slugs, so the first slash is the boundary and a model id keeps its own.
 */
export const modelValueOf = (model: ChatModelRef | null | undefined) =>
  model ? `${model.providerId}/${model.modelId}` : ''

type ChatModelOption = { value: string; label: string }
type ChatModelOptionEntry =
  | ChatModelOption
  | { type: 'group'; label: string; options: ChatModelOption[] }

/** One `group` entry per provider: the select renders these as list-group headers. */
export const chatModelOptions = computed<ChatModelOptionEntry[]>(() => {
  const groups = new Map<string, { type: 'group'; label: string; options: ChatModelOption[] }>()

  for (const model of availableModels.value) {
    const option = { value: modelValueOf(model), label: model.modelName }
    const group = groups.get(model.providerId)

    if (group) {
      group.options.push(option)
    } else {
      groups.set(model.providerId, { type: 'group', label: model.providerName, options: [option] })
    }
  }

  return [...groups.values()]
})

export const parseModelValue = (value: unknown): ChatModelRef | null => {
  if (typeof value !== 'string') {
    return null
  }

  const slash = value.indexOf('/')

  return slash > 0 && slash < value.length - 1
    ? { providerId: value.slice(0, slash), modelId: value.slice(slash + 1) }
    : null
}
