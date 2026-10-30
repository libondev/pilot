import type { ChatContainer, ChatSessionSummary } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'

/**
 * Application-wide chat data: the session and container lists, plus the workspace of the conversation
 * last opened. The conversation on screen — its state, queue and composer — belongs to the page that
 * shows it; `session.ts` owns that side.
 */

export const sessions = ref<ChatSessionSummary[]>([])
export const containers = ref<ChatContainer[]>([])

/** Where the conversation last opened lives, for the pages that outlive it (header, settings). */
export const lastChat = ref<{ sessionId: string; containerId: string } | null>(null)

/** Failures of the list-level actions: containers, rename, archive and delete. */
export const requestError = ref('')

/** The sidebar's main list. Archived conversations are exported separately, not dropped. */
export const chatSessions = computed(() => sessions.value.filter((session) => !session.archived))
export const archivedChatSessions = computed(() =>
  sessions.value.filter((session) => session.archived),
)
export const chatContainers = computed<readonly ChatContainer[]>(() => containers.value)

export const rememberLastChat = (sessionId: string, containerId: string) => {
  lastChat.value = { sessionId, containerId }
}

export const clearRequestError = () => {
  requestError.value = ''
}

export const refreshChatState = async () => {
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
