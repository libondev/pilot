import type { ChatMessage } from '../../../shared/chat/chat.js'
import { computed } from 'vue'

export type HistoryRow = ChatMessage & { viewKey: string }

/** Persisted transcript rows excluding the live streaming reply, with stable wrapper references. */
export const useHistoryMessages = (options: {
  messages: () => readonly ChatMessage[]
  streaming: () => boolean
  replyId: () => string | undefined
  rowKeyOf: (message: ChatMessage) => string
}) => {
  const rowCache = new WeakMap<ChatMessage, HistoryRow>()
  let prev: HistoryRow[] = []

  return computed<HistoryRow[]>(() => {
    const raw = options.messages()
    const replyId = options.replyId()
    const live = options.streaming() && replyId ? replyId : undefined
    let filtered = raw

    // The finished reply can land one event before `streaming` clears; hide it until then.
    if (live) {
      if (raw.at(-1)?.id === live) {
        filtered = raw.slice(0, -1)
      } else if (raw.some((message) => message.id === live)) {
        filtered = raw.filter((message) => message.id !== live)
      }
    }

    // A fork's copy keeps the key of the message it came from, so opening it patches rows in place.
    const next = filtered.map((message) => {
      const viewKey = options.rowKeyOf(message)
      const cached = rowCache.get(message)

      if (cached && cached.viewKey === viewKey) {
        return cached
      }

      const row = { ...message, viewKey }
      rowCache.set(message, row)

      return row
    })

    if (next.length === prev.length && next.every((row, index) => row === prev[index])) {
      return prev
    }

    prev = next

    return next
  })
}
