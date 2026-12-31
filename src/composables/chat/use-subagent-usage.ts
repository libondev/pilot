import type { ChatUsageRow } from '../../../shared/chat/chat.js'
import { onUnmounted, shallowRef, watch } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'

const refreshDelayMs = 150

/** Usage lines of a conversation's descendants, refreshed when a child run or side call changes. */
export const useSubagentUsage = (
  sessionId: () => string | undefined,
  enabled: () => boolean = () => true,
) => {
  const rows = shallowRef<ChatUsageRow[]>([])
  let descendants = new Set<string>()
  let loadGen = 0
  let refreshTimer: ReturnType<typeof setTimeout> | undefined

  const clearRefreshTimer = () => {
    clearTimeout(refreshTimer)
    refreshTimer = undefined
  }

  const reset = () => {
    loadGen += 1
    clearRefreshTimer()
    rows.value = []
    descendants = new Set()
  }

  const load = async () => {
    const id = sessionId()

    if (!id || !enabled() || !electronApi) {
      return
    }

    const gen = (loadGen += 1)

    try {
      const next = await electronApi.chat.subagentUsage(id)

      if (sessionId() === id && gen === loadGen) {
        rows.value = next
        descendants = new Set(next.map((row) => row.id))
      }
    } catch {
      // Keep the last snapshot on a transient read failure
    }
  }

  const scheduleLoad = () => {
    clearRefreshTimer()
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void load()
    }, refreshDelayMs)
  }

  watch(
    [sessionId, enabled],
    ([id, active], previous) => {
      if (id !== previous?.[0]) {
        reset()
      }

      if (id && active) {
        void load()
      } else {
        clearRefreshTimer()
      }
    },
    { immediate: true },
  )

  const stopListening = electronApi?.chat.onEvent((event) => {
    const id = sessionId()

    if (!id || !enabled()) {
      return
    }

    if (event.type === 'subagents') {
      if (event.parentSessionId === id || descendants.has(event.parentSessionId)) {
        scheduleLoad()
      }

      return
    }

    if (event.type === 'session') {
      const parentId = event.session.parentSessionId

      if (
        parentId === id ||
        (parentId !== undefined && descendants.has(parentId)) ||
        descendants.has(event.sessionId)
      ) {
        scheduleLoad()
      }
    }
  })

  onUnmounted(() => {
    clearRefreshTimer()
    stopListening?.()
  })

  return { rows }
}
