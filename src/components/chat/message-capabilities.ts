import type { ChatMessage, ChatPart } from '../../../shared/chat/chat.js'
import type { Ref } from 'vue'
import { computed } from 'vue'

export type StreamingItem = { id: string; kind: 'streaming' }

export type ChatListItem = ChatMessage | StreamingItem

export const isStreaming = (item: ChatListItem): item is StreamingItem => 'kind' in item

type CapabilityContext = {
  items: Readonly<Ref<readonly ChatListItem[]>>
  streaming: Readonly<Ref<boolean>>
  writable: Readonly<Ref<boolean>>
  editing: Readonly<Ref<boolean>>
  followUps: Readonly<Ref<boolean>>
}

/** Only the follow-ups of a finished reply; anything else on its parts is a step. */
export const suggestionsFor = (item: ChatMessage) =>
  (item.parts ?? []).flatMap((part) => (part.type === 'suggestions' ? part.items : []))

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

export const createMessageCapabilities = ({
  items,
  streaming,
  writable,
  editing,
  followUps,
}: CapabilityContext) => {
  // Both cut the conversation, and a reply in flight would be cut by a run the main process holds.
  const lastReplyId = computed(() => {
    if (streaming.value) {
      return undefined
    }

    const last = items.value.at(-1)

    return last && !isStreaming(last) && last.role === 'assistant' ? last.id : undefined
  })

  const isLastReply = (item: ChatMessage) => lastReplyId.value === item.id

  /** A failed reply has no text to offer, even if a partial one was streamed. */
  const hasReplyText = (item: ChatMessage) => !item.error && Boolean(item.content)

  const canCopyReply = (item: ChatMessage) => hasReplyText(item) && !item.interrupted

  const hasVariants = (item: ChatMessage) => (item.variantCount ?? 1) > 1

  const canRegenerate = (item: ChatMessage) => isLastReply(item) && writable.value

  /** A stop before the first token leaves nothing to continue; a tool call already written is a rest to write. */
  const wroteSomething = (item: ChatMessage) =>
    (item.parts ?? []).some(
      (part) =>
        ['tool', 'output-image'].includes(part.type) ||
        ((part.type === 'text' || part.type === 'thinking') && part.text.length > 0),
    )

  const canContinue = (item: ChatMessage) =>
    isLastReply(item) &&
    writable.value &&
    (item.interrupted === true || (item.stopped === true && wroteSomething(item)))

  const canForkReply = (item: ChatMessage) => hasReplyText(item) && writable.value

  /** Not while the box holds an edit: the chips belong to the answer that just ended. */
  const canShowSuggestions = (item: ChatMessage) =>
    followUps.value &&
    writable.value &&
    !editing.value &&
    isLastReply(item) &&
    !item.error &&
    !item.stopped &&
    !item.interrupted &&
    suggestionsFor(item).length > 0

  /** A reply still streaming is writing the tail a rewind would cut. */
  const canRewind = computed(() => !streaming.value && writable.value)

  return {
    lastReplyId,
    isLastReply,
    hasReplyText,
    canCopyReply,
    hasVariants,
    canRegenerate,
    canContinue,
    canForkReply,
    canShowSuggestions,
    canRewind,
  }
}
