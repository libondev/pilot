import type { ChatContainer, ChatSessionSummary, WorkspaceRoot } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { withApi } from '../../ipc/action.js'
import { defaultWorkspaceDir } from '../use-default-workspace.js'

/** Application-wide chat data; the conversation on screen belongs to its page (`session.ts`). */

export const sessions = ref<ChatSessionSummary[]>([])
export const containers = ref<ChatContainer[]>([])

/** Where the conversation last opened lives, for the pages that outlive it (header, settings). */
export const lastChat = ref<{ sessionId: string; containerId: string } | null>(null)

/** Failures of the list-level actions: containers, rename, archive and delete. */
export const requestError = ref('')

export const chatSessions = computed(() => sessions.value.filter((session) => !session.archived))
export const archivedChatSessions = computed(() =>
  sessions.value.filter((session) => session.archived),
)
export const chatContainers = computed<readonly ChatContainer[]>(() => containers.value)

/** The workspace a conversation is filed under, or undefined while its id is unknown. */
export const containerOf = (containerId: string | undefined) =>
  chatContainers.value.find((entry) => entry.id === containerId)

/** The folders a conversation runs in. The default container stores none: main runs it in the
 * default workspace, so the renderer has to resolve relative paths there too. */
export const containerRootsOf = (containerId: string | undefined): readonly WorkspaceRoot[] => {
  const stored = containerOf(containerId)?.roots ?? []

  if (stored.length || !defaultWorkspaceDir.value) {
    return stored
  }

  return [{ path: defaultWorkspaceDir.value, name: null }]
}

export const rememberLastChat = (sessionId: string, containerId: string) => {
  lastChat.value = { sessionId, containerId }
}

export const clearRequestError = () => {
  requestError.value = ''
}

export const refreshChatState = async () => {
  const next = await withApi(
    async (api) => {
      const [nextSessions, nextContainers] = await Promise.all([
        api.chat.list(),
        api.chat.containers(),
      ])

      return { sessions: nextSessions, containers: nextContainers }
    },
    undefined,
    (cause) => {
      requestError.value = errorText(cause)
    },
  )

  if (next) {
    sessions.value = next.sessions
    containers.value = next.containers
  }
}
