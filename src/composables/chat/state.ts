import type { ChatContainer, ChatSessionSummary, WorkspaceRoot } from '../../../shared/chat/chat.js'
import { computed, shallowRef, shallowReadonly } from 'vue'
import { defaultChatContainerId } from '../../../shared/chat/chat.js'
import { localConnectionId } from '../../../shared/workspace/connections.js'
import { errorText } from '../../i18n/errors.js'
import { withApi } from '../../ipc/action.js'
import { defaultWorkspaceDir } from '../use-default-workspace.js'

/** Application-wide chat data; the conversation on screen belongs to its page (`session.ts`). */

export const sessions = shallowRef<ChatSessionSummary[]>([])

const containers = shallowRef<ChatContainer[]>([])

/** Where the conversation last opened lives, for the pages that outlive it (header, settings). */
export const lastChat = shallowRef<{ sessionId: string; containerId: string } | null>(null)

/** Failures of the list-level actions: containers, rename, archive and delete. */
export const requestError = shallowRef('')

export const chatSessions = computed(() => sessions.value.filter((session) => !session.archived))
export const chatContainers = shallowReadonly(containers)

export const setContainers = (next: ChatContainer[]) => {
  containers.value = next
}

/** Resolves a container id against loaded containers, falling back to default if removed. */
export const resolveContainerId = (containerId: string | undefined): string => {
  if (!containerId) {
    return ''
  }

  const known =
    !containers.value.length || containers.value.some((entry) => entry.id === containerId)

  return known ? containerId : defaultChatContainerId
}

/** One index for every reader that names a conversation by id; the list arrives whole on a push. */
export const sessionById = computed(() => new Map(sessions.value.map((entry) => [entry.id, entry])))

/** One index for every reader that names a workspace by id. */
export const containerById = computed(
  () => new Map(containers.value.map((entry) => [entry.id, entry])),
)

/** The workspace a conversation is filed under, or undefined while its id is unknown. */
export const containerOf = (containerId: string | undefined) =>
  containerId ? containerById.value.get(containerId) : undefined

/** The folders a conversation runs in. The default container stores none: main runs it in the
 * default workspace, so the renderer has to resolve relative paths there too. */
export const containerRootsOf = (containerId: string | undefined): readonly WorkspaceRoot[] => {
  const stored = containerOf(containerId)?.roots ?? []

  if (stored.length || !defaultWorkspaceDir.value) {
    return stored
  }

  return [
    {
      id: `default:${defaultWorkspaceDir.value}`,
      connectionId: localConnectionId,
      path: defaultWorkspaceDir.value,
      name: null,
    },
  ]
}

export const rememberLastChat = (sessionId: string, containerId: string) => {
  lastChat.value = { sessionId, containerId }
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
