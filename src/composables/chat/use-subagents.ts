import type { ChatEvent, ChatSubagentSummary } from '../../../shared/chat/chat.js'
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'

/** Child subagent sessions of one conversation, kept current by the main process. */
export const useSubagents = (
  sessionId: () => string | undefined,
  initial?: () => readonly ChatSubagentSummary[] | undefined,
) => {
  const items = shallowRef<ChatSubagentSummary[]>([])
  const activeCount = computed(
    () => items.value.filter((item) => item.running || item.waiting).length,
  )

  const load = async (id: string) => {
    try {
      const list = await electronApi?.chat.listSubagents(id)

      if (list && sessionId() === id) {
        items.value = list
      }
    } catch {}
  }

  watch(
    sessionId,
    (id) => {
      const seeded = initial?.()

      if (id && seeded !== undefined) {
        items.value = [...seeded]
        return
      }

      items.value = []

      if (id) {
        void load(id)
      }
    },
    { immediate: true },
  )

  const stopListening = electronApi?.chat.onEvent((event: ChatEvent) => {
    if (event.type === 'subagents' && event.parentSessionId === sessionId()) {
      items.value = event.subagents
    }
  })
  onUnmounted(() => stopListening?.())

  return { items, activeCount }
}
