import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { draftContainerOf } from './drafts.js'
import { lastChat, sessions } from './state.js'

const pathFor = (containerId: string | undefined) =>
  containerId ? `/?container=${encodeURIComponent(containerId)}` : '/'

/** A new chat keeps the workspace of the conversation on screen, or the last one on a page without one. */
export const useNewChatPath = () => {
  const route = useRoute()

  return computed(() => {
    const id = (route.params as Record<string, unknown>).id
    const last = lastChat.value

    if (typeof id !== 'string' || !id) {
      return pathFor(last?.containerId)
    }

    return pathFor(
      draftContainerOf(id) ??
        sessions.value.find((entry) => entry.id === id)?.containerId ??
        (last?.sessionId === id ? last.containerId : ''),
    )
  })
}
