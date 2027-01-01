import type { ChatContainer, ChatSessionSummary } from '../../../shared/chat/chat.js'
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  chatContainers,
  chatSessions,
  containerById,
  sessionById,
  sessions,
} from '../chat/state.js'
import { appSettings, setSetting } from '../use-app-settings.js'

type SidebarTreeNode = { value: string; label: string; children?: SidebarTreeNode[] }

export const containerValue = (id: string) => `c:${id}`
export const sessionValue = (id: string) => `s:${id}`

// Shared with the header's search, which has to reveal a workspace it navigates into.
const expandedKeys = shallowRef<string[]>([])

export const expandContainers = (keys: readonly string[]) => {
  if (keys.length) {
    expandedKeys.value = [...new Set([...expandedKeys.value, ...keys])]
  }
}

// Values are prefixed because a container and a session share the id space; the indexes include
// archived rows, since a node of either list has to resolve.
export const sessionOf = (value: unknown) =>
  typeof value === 'string' && value.startsWith('s:')
    ? sessionById.value.get(value.slice(2))
    : undefined

export const containerOfNode = (value: unknown) =>
  typeof value === 'string' && value.startsWith('c:')
    ? containerById.value.get(value.slice(2))
    : undefined

const pinnedRank = (id: string) => {
  const index = appSettings.value.pinnedWorkspaces.indexOf(id)

  return index === -1 ? Number.MAX_SAFE_INTEGER : index
}

export const isPinned = (id: string) => pinnedRank(id) !== Number.MAX_SAFE_INTEGER

export const pinToTop = (id: string) =>
  void setSetting('pinnedWorkspaces', [
    id,
    ...appSettings.value.pinnedWorkspaces.filter((entry) => entry !== id),
  ])

export const togglePinned = (id: string) =>
  void setSetting(
    'pinnedWorkspaces',
    isPinned(id)
      ? appSettings.value.pinnedWorkspaces.filter((entry) => entry !== id)
      : [id, ...appSettings.value.pinnedWorkspaces],
  )

/**
 * A container's display name; the built-in default shows its localized label instead of a stored name.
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
  const showArchived = shallowRef(false)
  const shownSessions = computed(() =>
    showArchived.value ? sessions.value.filter((session) => session.archived) : chatSessions.value,
  )

  // A reorder under the pointer would move the row about to be clicked; the list keeps the order it
  // had when the pointer entered until it leaves.
  const frozenOrder = shallowRef<Map<string, number> | null>(null)

  const holdOrder = () => {
    frozenOrder.value ??= new Map(shownSessions.value.map((session, index) => [session.id, index]))
  }

  const releaseOrder = () => {
    frozenOrder.value = null
  }

  const containerName = useContainerName()

  const nodesOf = (sessions: ChatSessionSummary[]): SidebarTreeNode[] =>
    sessions.map((session) => ({
      value: sessionValue(session.id),
      label: session.title || t('chat.untitled'),
    }))

  const tree = computed<SidebarTreeNode[]>(() => {
    const byContainer = new Map<string, ChatSessionSummary[]>()
    const rank = frozenOrder.value
    // A session that appeared while held has no rank and opens at the top, where it would have been
    const ordered = rank
      ? [...shownSessions.value].sort(
          (left, right) => (rank.get(left.id) ?? -1) - (rank.get(right.id) ?? -1),
        )
      : shownSessions.value

    for (const session of ordered) {
      const bucket = byContainer.get(session.containerId)

      if (bucket) {
        bucket.push(session)
      } else {
        byContainer.set(session.containerId, [session])
      }
    }

    return [...chatContainers.value]
      .sort((left, right) => pinnedRank(left.id) - pinnedRank(right.id))
      .map((container) => ({
        value: containerValue(container.id),
        label: containerName(container),
        children: nodesOf(byContainer.get(container.id) ?? []),
        isLeaf: false,
      }))
  })

  return { showArchived, tree, expandedKeys, expandContainers, holdOrder, releaseOrder }
}
