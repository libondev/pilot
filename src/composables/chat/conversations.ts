import type { ChatAnswers, ChatModelRef, ChatThinkingLevel } from '../../../shared/chat/chat.js'
import {
  clampThinkingLevel,
  defaultChatContainerId,
  defaultChatThinkingLevel,
} from '../../../shared/chat/chat.js'
import { AppError } from '../../../shared/core/app-error.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { plain } from '../../ipc/plain.js'
import { appSettings, setSetting } from '../use-app-settings.js'
import {
  availableModels,
  modelEffortLevelsOf,
  modelValueOf,
  parseModelValue,
  refreshChatCatalog,
} from './catalog.js'
import { composer, flushComposerSave, setComposer, takePendingSave } from './composer.js'
import {
  active,
  activeDraft,
  containers,
  handleEvent,
  loading,
  refreshChatState,
  requestError,
} from './state.js'

/**
 * Everything the user does to a conversation: opening one, sending to it, changing its model and
 * effort, archiving and deleting — plus the container actions the sidebar and the picker offer.
 * Reads and writes the state in state.ts; the composer's unsent text is flushed or restored at the
 * moments a conversation is left or entered.
 */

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

/** Runs once, before the app mounts, so every page reads the same lists and one subscription. */
export const initChat = async () => {
  subscribe()
  await Promise.all([refreshChatState(), refreshChatCatalog()])
}

/** Reports which conversation is on screen; a reply that finishes while it is open counts as read. */
export const setActiveChat = (id: string | null) => api?.chat.setActive(id)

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
    availableModels.value.some(
      (model) => model.providerId === remembered.providerId && model.modelId === remembered.modelId,
    )
    ? remembered
    : null
}

/**
 * A model keeps the level it was last given, because its levels are not the other model's levels.
 * A level the model no longer offers falls to the nearest one it does, so a curated-away tier
 * cannot come back through the memory.
 */
const rememberedChatEffort = (model: ChatModelRef | null): ChatThinkingLevel =>
  clampThinkingLevel(
    (model ? appSettings.value.chatEfforts[modelValueOf(model)] : undefined) ??
      defaultChatThinkingLevel,
    modelEffortLevelsOf(model),
  )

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
      todos: [],
    },
    streaming: false,
    partial: '',
    parts: [],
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
          todos: [],
        },
        streaming: false,
        partial: '',
        parts: [],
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
  const model = state?.session.model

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
  active.value = {
    ...state,
    streaming: true,
    partial: '',
    parts: [],
    // A new message clears the previous run's failure and the question it may have been blocked on
    error: undefined,
    questionnaire: undefined,
  }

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

/**
 * Hands the answers to the `askUser` call the run is blocked on. The main process pushes the state
 * that reopens the form, so the caller only needs to clear it when the question is already gone.
 */
export const answerChatQuestion = async (requestId: string, answers: ChatAnswers) => {
  if (!api) {
    return
  }

  try {
    await api.chat.answerQuestion(requestId, plain(answers))
    requestError.value = ''
  } catch (cause) {
    requestError.value = errorText(cause)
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
