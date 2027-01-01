import type { ChatContainer, ChatEvent } from '../../../shared/chat/chat.js'
import type { ElectronApi } from '../../../shared/ipc/ipc-api.js'
import { defaultChatContainerId } from '../../../shared/chat/chat.js'
import { errorText } from '../../i18n/errors.js'
import { withApi } from '../../ipc/action.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { appSettings } from '../use-app-settings.js'
import { refreshChatCatalog } from './catalog.js'
import { adoptDraftOf, clearDraftRow } from './drafts.js'
import { dispatchChatEvent, dispatchSessionsChanged } from './session.js'
import { refreshChatState, requestError, sessions, setContainers } from './state.js'
import { dispatchSubagentsEvent } from './use-subagents.js'

/** The chat features every page shares: one subscription, and the actions on the list of conversations. */

// One pair of listeners for the whole app. Releasing before subscribing again keeps a second
// `initChat` from stacking one: both would run, and every delta would be applied twice.
let releases: (() => void)[] = []

const releaseAll = () => {
  for (const release of releases) {
    release()
  }

  releases = []
}

// The lists are application state; a conversation's own events go to the pages that show one
const handleEvent = (event: ChatEvent) => {
  if (event.type === 'sessions') {
    sessions.value = event.sessions
    dispatchSessionsChanged(event.sessions)

    return
  }

  if (event.type === 'containers') {
    setContainers(event.containers)

    return
  }

  if (event.type === 'subagents') {
    dispatchSubagentsEvent(event.parentSessionId, event.subagents)

    return
  }

  if (
    event.type === 'shared-notes' ||
    event.type === 'shared-tasks' ||
    event.type === 'shared-board'
  ) {
    return
  }

  dispatchChatEvent(event)
}

const subscribe = () => {
  if (!api) {
    return
  }

  releaseAll()

  releases = [api.chat.onEvent(handleEvent), api.models.onChange(() => void refreshChatCatalog())]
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

const reportRequestError = (cause: unknown) => {
  requestError.value = errorText(cause)
}

const changeContainers = (request: (chat: ElectronApi['chat']) => Promise<ChatContainer | null>) =>
  withApi(
    async (api) => {
      const container = await request(api.chat)

      // Read back rather than push the reply: a container that already existed comes with the roots,
      // the file and the icon the store has, which the reply of a fresh insert does not rewrite
      if (container) {
        setContainers(await api.chat.containers())
      }

      return container
    },
    null,
    reportRequestError,
  )

/** Opens the native picker; null when the user cancels. */
export const openChatContainer = (kind: 'folder' | 'workspace') =>
  changeContainers((chat) => chat.addContainer(kind))

/** Adds the folder or `.code-workspace` file a path names, as when it is dropped on the sidebar. */
export const openChatContainerAt = (path: string) =>
  changeContainers((chat) => chat.addContainerPath(path))

/** Opens the native folder picker and appends the chosen folder to a workspace. */
export const addChatContainerRoot = (id: string) =>
  changeContainers((chat) => chat.addContainerRoot(id))

/** Drops one root from the workspace; the folder stays on disk. */
export const removeChatContainerRoot = (id: string, index: number) =>
  changeContainers((chat) => chat.removeContainerRoot(id, index))

export const removeChatContainer = async (id: string) => {
  const removed = await withApi(
    async (api) => {
      await api.chat.removeContainer(id)

      return true
    },
    false,
    reportRequestError,
  )

  if (!removed) {
    return
  }

  const source = appSettings.value.draftIds[id]
  const target = appSettings.value.draftIds[defaultChatContainerId]

  // The workspace's draft row followed it to the built-in one, so its id replaces that workspace's
  // own draft instead of leaving one of them without a mapping
  adoptDraftOf(id, defaultChatContainerId)

  if (source && target && target !== source) {
    await withApi(
      async () => {
        await clearDraftRow(target, defaultChatContainerId)
      },
      undefined,
      reportRequestError,
    )
  }
}

export const renameChatContainer = (id: string, name: string) =>
  withApi(
    async (api) => {
      await api.chat.renameContainer(id, name)
    },
    undefined,
    reportRequestError,
  )

export const renameChatSession = (id: string, title: string) =>
  withApi(
    async (api) => {
      await api.chat.renameSession(id, title)
    },
    undefined,
    reportRequestError,
  )

/** Asks the model for a new short title, even when automatic titles are off. */
export const regenerateChatTitle = (id: string) =>
  withApi(
    async (api) => {
      await api.chat.regenerateTitle(id)
    },
    undefined,
    reportRequestError,
  )

export const setChatArchived = (id: string, archived: boolean) =>
  withApi(
    async (api) => {
      if (archived) {
        await api.chat.archive(id)
      } else {
        await api.chat.unarchive(id)
      }

      requestError.value = ''
    },
    undefined,
    reportRequestError,
  )

export const deleteChat = (id: string) =>
  withApi(
    async (api) => {
      await api.chat.deleteChat(id)
      requestError.value = ''
    },
    undefined,
    reportRequestError,
  )
