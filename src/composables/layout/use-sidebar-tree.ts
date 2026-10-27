import type { ChatContainer, ChatSessionSummary } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { archivedChatSessions, chatContainers, chatSessions, sessions } from '../chat/state.js'

type SidebarTreeNode = { value: string; label: string; children?: SidebarTreeNode[] }

export type { TreeOption as SidebarNode } from 'pxd'

export const containerValue = (id: string) => `c:${id}`
export const sessionValue = (id: string) => `s:${id}`

// Values are prefixed because a container and a session share the id space. The indexes live here,
// not in the composable, so a node row can resolve its own value without building a second copy.
// Archived rows are in here too: a node of either list has to resolve.
const sessionIndex = computed(() => new Map(sessions.value.map((session) => [session.id, session])))
const containerIndex = computed(
  () => new Map(chatContainers.value.map((container) => [container.id, container])),
)

/** Turns a node value back into the row it was built from. */
export const sessionOf = (value: unknown) =>
  typeof value === 'string' && value.startsWith('s:')
    ? sessionIndex.value.get(value.slice(2))
    : undefined

export const containerOf = (value: unknown) =>
  typeof value === 'string' && value.startsWith('c:')
    ? containerIndex.value.get(value.slice(2))
    : undefined

/**
 * A container's display name. The built-in default one has no name of its own worth showing: it is
 * listed under its localized label everywhere the tree, the picker and the chat header name one.
 */
export const useContainerName = () => {
  const { t } = useI18n()

  return (container: Pick<ChatContainer, 'kind' | 'name'>) =>
    container.kind === 'default' ? t('chat.defaultWorkspace') : container.name
}

/** One workspace row per container, its conversations as children. */
export const useSidebarTree = () => {
  const { t } = useI18n()

  // Archived conversations keep their place under their own workspace; this only decides whether they
  // are in the tree at all.
  const showArchived = ref(false)
  const shownSessions = computed(() =>
    showArchived.value ? archivedChatSessions.value : chatSessions.value,
  )

  const containerName = useContainerName()

  const nodesOf = (sessions: ChatSessionSummary[]): SidebarTreeNode[] =>
    sessions.map((session) => ({
      value: sessionValue(session.id),
      label: session.title || t('chat.untitled'),
    }))

  const tree = computed<SidebarTreeNode[]>(() =>
    chatContainers.value.map((container) => ({
      value: containerValue(container.id),
      label: containerName(container),
      children: nodesOf(
        shownSessions.value.filter((session) => session.containerId === container.id),
      ),
      isLeaf: false,
    })),
  )

  return { showArchived, tree }
}
