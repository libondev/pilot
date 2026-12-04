import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { draftContainerOf } from './drafts.js'
import { lastChat, sessions } from './state.js'

/** A new chat keeps the workspace of the conversation on screen; a page naming none gets the default. */
export const useNewChatPath = () => {
  const route = useRoute()

  return computed(() => {
    const id = (route.params as Record<string, unknown>).id

    if (typeof id !== 'string' || !id) {
      return '/'
    }

    const last = lastChat.value
    const containerId =
      draftContainerOf(id) ??
      sessions.value.find((entry) => entry.id === id)?.containerId ??
      (last?.sessionId === id ? last.containerId : '')

    return containerId ? `/?container=${encodeURIComponent(containerId)}` : '/'
  })
}
