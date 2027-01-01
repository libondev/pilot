import type { ChatMessage, ChatPart } from '../../../shared/chat/chat.js'
import { isIncompleteReply } from '../../../shared/chat/chat.js'

type ChangesPart = Extract<ChatPart, { type: 'changes' }>

const changesParts = new WeakMap<readonly ChatPart[], ChangesPart | undefined>()

const changesPartOf = (item: ChatMessage) => {
  const parts = item.parts

  if (!parts) {
    return undefined
  }

  if (changesParts.has(parts)) {
    return changesParts.get(parts)
  }

  const part = parts.findLast((entry): entry is ChangesPart => entry.type === 'changes')
  changesParts.set(parts, part)

  return part
}

export const changesFor = (item: ChatMessage) => changesPartOf(item)?.files ?? []

/** `0` when the turn recorded none, which is the checkpoint a diff reads. */
export const changesSeqOf = (item: ChatMessage) => changesPartOf(item)?.seq ?? 0

/** Both cut the conversation, and a reply in flight would be cut by a run the main process holds. */
export const lastReplyIdOf = (
  items: readonly ChatMessage[],
  streaming: boolean,
): string | undefined => {
  if (streaming) {
    return undefined
  }

  const last = items.at(-1)

  return last && last.role === 'assistant' ? last.id : undefined
}

/** A failed reply has no text to offer, even if a partial one was streamed. */
export const hasReplyText = (item: ChatMessage) => !item.error && Boolean(item.content)

export const canCopyReply = (item: ChatMessage) => hasReplyText(item) && !item.interrupted

export const hasVariants = (item: ChatMessage) => (item.variantCount ?? 1) > 1

export const canRegenerateReply = (item: ChatMessage) => !isIncompleteReply(item)

export const canContinueReply = (item: ChatMessage) => isIncompleteReply(item)
