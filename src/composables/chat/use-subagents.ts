import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'
import { computed, shallowRef, watch } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'

const empty: ChatSubagentSummary[] = []
const maxCached = 32
const cache = shallowRef(new Map<string, ChatSubagentSummary[]>())
const pending = new Set<string>()

const store = (id: string, subagents: readonly ChatSubagentSummary[]) => {
  const next = new Map(cache.value)
  next.delete(id)
  next.set(id, [...subagents])

  while (next.size > maxCached) {
    const oldest = next.keys().next().value

    if (oldest === undefined) {
      break
    }

    next.delete(oldest)
  }

  cache.value = next
}

/** Receives `subagents` events from the single app-wide chat subscription in `conversations.ts`. */
export const dispatchSubagentsEvent = (
  parentSessionId: string,
  subagents: readonly ChatSubagentSummary[],
) => {
  if (!cache.value.has(parentSessionId) && !pending.has(parentSessionId)) {
    return
  }

  pending.delete(parentSessionId)
  store(parentSessionId, subagents)
}

/** Child subagent sessions of one conversation, shared across components for the same parent id. */
export const useSubagents = (
  sessionId: () => string | undefined,
  initial?: () => readonly ChatSubagentSummary[] | undefined,
) => {
  const items = computed(() => {
    const id = sessionId()

    return (id ? cache.value.get(id) : undefined) ?? empty
  })

  watch(
    [sessionId, () => initial?.()],
    ([id, seeded]) => {
      if (!id) {
        return
      }

      if (seeded !== undefined) {
        pending.delete(id)
        store(id, seeded)
        return
      }

      if (cache.value.has(id) || pending.has(id) || !electronApi) {
        return
      }

      pending.add(id)
      void electronApi.chat
        .listSubagents(id)
        .then((list) => {
          if (!cache.value.has(id)) {
            store(id, list)
          }
        })
        .catch(() => undefined)
        .finally(() => {
          pending.delete(id)
        })
    },
    { immediate: true },
  )

  return { items }
}
