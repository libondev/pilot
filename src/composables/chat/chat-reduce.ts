import type {
  ChatEvent,
  ChatHistory,
  ChatHistoryEntry,
  ChatMessage,
  ChatMessageOp,
  ChatPart,
  ChatSessionState,
} from '../../../shared/chat/chat.js'
import { historyEntryOf } from '../../../shared/chat/chat.js'

export type ChatSessionEvent = Extract<
  ChatEvent,
  { type: 'session' | 'messages' | 'run' | 'delta' | 'part' }
>

/** Applies transcript ops the way the main process emits them, copying only once a change lands. */
export const applyMessageOps = (
  messages: readonly ChatMessage[],
  ops: readonly ChatMessageOp[],
): ChatMessage[] => {
  let next = messages as ChatMessage[]
  let copied = false
  const copy = () => {
    if (!copied) {
      next = [...next]
      copied = true
    }
  }

  for (const op of ops) {
    if (op.op === 'reset') {
      next = [...op.messages]
      copied = true
      continue
    }

    if (op.op === 'remove') {
      next = next.filter((message) => message.id !== op.id)
      copied = true
      continue
    }

    copy()

    if (op.op === 'append') {
      const last = next.length - 1

      if (last >= 0 && next[last]!.id === op.message.id) {
        next[last] = op.message
      } else {
        next.push(op.message)
      }

      continue
    }

    const last = next.length - 1

    if (last >= 0 && next[last]!.id === op.message.id) {
      next[last] = op.message
      continue
    }

    const index = next.findIndex((message) => message.id === op.message.id)

    if (index < 0) {
      next.push(op.message)
    } else {
      next[index] = op.message
    }
  }

  return next
}

export const withPart = (parts: readonly ChatPart[], part: ChatPart): ChatPart[] => {
  const next: ChatPart[] = []
  let found = false

  for (const entry of parts) {
    if (entry.id === part.id) {
      next.push(part)
      found = true
    } else {
      next.push(entry)
    }
  }

  if (!found) {
    next.push(part)
  }

  return next
}

const applyHistoryOps = (history: ChatHistory, ops: readonly ChatMessageOp[]): ChatHistory => {
  let entries = history.entries as ChatHistoryEntry[]
  let hasEarlier = history.hasEarlier
  let copied = false
  const copy = () => {
    if (!copied) {
      entries = [...entries]
      copied = true
    }
  }
  const applyEntry = (entry: ChatHistoryEntry) => {
    const last = entries.length - 1

    if (last >= 0 && (entries[last]!.id === entry.id || entries[last]!.seq === entry.seq)) {
      entries[last] = entry
      return
    }

    const index = entries.findIndex((item) => item.id === entry.id || item.seq === entry.seq)

    if (index < 0) {
      entries.push(entry)
    } else {
      entries[index] = entry
    }
  }

  for (const op of ops) {
    if (op.op === 'reset') {
      entries = [...op.history.entries]
      hasEarlier = op.history.hasEarlier
      copied = true
    } else if (op.op === 'remove') {
      entries = entries.filter((entry) => entry.id !== op.id)
      copied = true
    } else if (op.op === 'append') {
      copy()
      const entry = historyEntryOf(op.message)
      const last = entries.length - 1

      if (last >= 0 && (entries[last]!.id === entry.id || entries[last]!.seq === entry.seq)) {
        entries[last] = entry
      } else {
        entries.push(entry)
      }
    } else {
      copy()
      applyEntry(historyEntryOf(op.message))
    }
  }

  return { hasEarlier, entries }
}

/** Applies one session-scoped event to a snapshot; undefined when the event is stale or not one. */
export const applyChatEvent = (
  state: ChatSessionState,
  event: ChatSessionEvent,
): ChatSessionState | undefined => {
  if (event.sessionId !== state.session.id || event.revision <= state.revision) {
    return undefined
  }

  if (event.type === 'session') {
    return {
      ...state,
      session: {
        ...event.session,
        messages: state.session.messages,
        history: state.session.history,
      },
      revision: event.revision,
    }
  }

  if (event.type === 'messages') {
    return {
      ...state,
      session: {
        ...state.session,
        messages: applyMessageOps(state.session.messages, event.ops),
        history: applyHistoryOps(state.session.history, event.ops),
      },
      revision: event.revision,
    }
  }

  if (event.type === 'run') {
    return { ...state, ...event.run, revision: event.revision }
  }

  if (event.type === 'part') {
    return { ...state, parts: withPart(state.parts, event.part), revision: event.revision }
  }

  return {
    ...state,
    parts: applyPartDelta(state.parts, event.partId, event.delta) ?? state.parts,
    revision: event.revision,
  }
}

/** Text and thinking parts grow by appended deltas; a delta naming no part leaves the list untouched. */
export const applyPartDelta = (
  parts: readonly ChatPart[],
  partId: string,
  delta: string,
): ChatPart[] | undefined => {
  let next: ChatPart[] | undefined

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!

    if (part.id !== partId || (part.type !== 'text' && part.type !== 'thinking')) {
      continue
    }

    next ??= parts.slice()
    next[index] = { ...part, text: part.text + delta }
  }

  return next
}
