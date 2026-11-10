import type { ChatContainer, ChatEvent } from '../../../shared/chat/chat.js'
import type { ElectronApi } from '../../../shared/ipc/ipc-api.js'
import { defaultChatContainerId } from '../../../shared/chat/chat.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { refreshChatCatalog } from './catalog.js'
import { adoptDraftOf } from './drafts.js'
import { dispatchChatEvent, dispatchSessionsChanged } from './session.js'
import { containers, refreshChatState, requestError, sessions } from './state.js'

/**
 * The chat features every page shares: one subscription to the main process, and the actions on the
 * session and container lists. Everything about the conversation on screen lives in `session.ts`,
 * one instance per page.
 */

// One pair of listeners for the whole app. Releasing before subscribing again is what keeps a second
// `initChat` from stacking one: both would run, and every delta would be applied twice.
let releases: (() => void)[] = []

const releaseAll = () => {
  for (const release of releases) {
    release()
  }

  releases = []
}

// The lists are application state; a conversation's own events are handed to the pages that show one
const handleEvent = (event: ChatEvent) => {
  if (event.type === 'sessions') {
    sessions.value = event.sessions
    dispatchSessionsChanged(event.sessions)

    return
  }

  if (event.type === 'containers') {
    containers.value = event.containers

    return
  }

  dispatchChatEvent(event)
}

const subscribe = () => {
  if (!api) {
    return
  }

  releaseAll()

  releases = [
    api.chat.onEvent(handleEvent),
    // A provider edit changes the model list and which of them can think, so re-read the catalog
    api.models.onChange(() => void refreshChatCatalog()),
  ]
}

// A hot reload replaces this module, and `initChat` is not run again: the old listeners have to let
// go and the new module has to pick them up, or the chat goes quiet until the page is reloaded.
if (import.meta.hot) {
  import.meta.hot.dispose(releaseAll)
  import.meta.hot.accept(() => subscribe())
}

/** Runs once, before the app mounts, so every page reads the same lists and one subscription. */
export const initChat = async () => {
  subscribe()
  await Promise.all([refreshChatState(), refreshChatCatalog()])
}

/** Adds the container an answered request names, then re-reads the list the sidebar renders. */
const addContainer = async (
  request: (chat: ElectronApi['chat']) => Promise<ChatContainer | null>,
) => {
  if (!api) {
    return null
  }

  try {
    const container = await request(api.chat)

    // Read back rather than push the reply: a container that already existed comes with the roots,
    // the file and the icon the store has, which the reply of a fresh insert does not rewrite
    if (container) {
      containers.value = await api.chat.containers()
    }

    return container
  } catch (cause) {
    requestError.value = errorText(cause)

    return null
  }
}

/** Opens the native picker; resolves to null when the user cancels. */
export const openChatContainer = (kind: 'folder' | 'workspace') =>
  addContainer((chat) => chat.addContainer(kind))

/** Adds the folder or `.code-workspace` file a path names, as when it is dropped on the sidebar. */
export const openChatContainerAt = (path: string) =>
  addContainer((chat) => chat.addContainerPath(path))

export const removeChatContainer = async (id: string) => {
  if (!api) {
    return
  }

  try {
    await api.chat.removeContainer(id)
    // The store moves the unsent text to the built-in workspace; its id follows it there
    adoptDraftOf(id, defaultChatContainerId)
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
