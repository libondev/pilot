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

/** A read or reset hands over the newest page; messages already loaded before it stay. */
export const keepLoadedEarlier = (
  loaded: readonly ChatMessage[],
  loadedHasEarlier: boolean,
  page: ChatMessage[],
  pageHasEarlier: boolean,
): { messages: ChatMessage[]; hasEarlier: boolean } => {
  const first = page[0]
  const loadedFirst = loaded[0]

  if (!pageHasEarlier || !first || !loadedFirst || loadedFirst.seq >= first.seq) {
    return { messages: page, hasEarlier: pageHasEarlier }
  }

  return {
    messages: [...loaded.filter((message) => message.seq < first.seq), ...page],
    hasEarlier: loadedHasEarlier,
  }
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

/** Applies transcript ops the way the main process emits them, copying only once a change lands. */
export const applyTranscriptOps = (
  transcript: { messages: readonly ChatMessage[]; history: ChatHistory },
  ops: readonly ChatMessageOp[],
): { messages: ChatMessage[]; history: ChatHistory } => {
  let messages = transcript.messages as ChatMessage[]
  let entries = transcript.history.entries as ChatHistoryEntry[]
  let hasEarlier = transcript.history.hasEarlier
  let copiedMessages = false
  let copiedEntries = false

  const copyMessages = () => {
    if (!copiedMessages) {
      messages = [...messages]
      copiedMessages = true
    }
  }

  const copyEntries = () => {
    if (!copiedEntries) {
      entries = [...entries]
      copiedEntries = true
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

  const applyMessage = (message: ChatMessage, append: boolean) => {
    const last = messages.length - 1

    if (last >= 0 && messages[last]!.id === message.id) {
      messages[last] = message
      return
    }

    if (append) {
      messages.push(message)
      return
    }

    const index = messages.findIndex((item) => item.id === message.id)

    if (index < 0) {
      messages.push(message)
    } else {
      messages[index] = message
    }
  }

  for (const op of ops) {
    if (op.op === 'reset') {
      const kept = keepLoadedEarlier(messages, hasEarlier, op.messages, op.history.hasEarlier)
      messages = kept.messages
      hasEarlier = kept.hasEarlier
      entries = [...op.history.entries]
      copiedMessages = true
      copiedEntries = true
      continue
    }

    if (op.op === 'remove') {
      messages = messages.filter((message) => message.id !== op.id)
      entries = entries.filter((entry) => entry.id !== op.id)
      copiedMessages = true
      copiedEntries = true
      continue
    }

    copyMessages()
    applyMessage(op.message, op.op === 'append')
    copyEntries()

    if (op.op === 'append') {
      const entry = historyEntryOf(op.message)
      const last = entries.length - 1

      if (last >= 0 && (entries[last]!.id === entry.id || entries[last]!.seq === entry.seq)) {
        entries[last] = entry
      } else {
        entries.push(entry)
      }
    } else {
      applyEntry(historyEntryOf(op.message))
    }
  }

  return {
    messages,
    history: copiedEntries ? { entries, hasEarlier } : transcript.history,
  }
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
    const transcript = applyTranscriptOps(state.session, event.ops)

    return {
      ...state,
      session: {
        ...state.session,
        messages: transcript.messages,
        history: transcript.history,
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
