import type { ChatMessage } from '../../../shared/chat/chat.js'
import type { Ref } from 'vue'
import { computed } from 'vue'

/** The list a page renders: stored messages, plus the reply that is still being written. */
export type ListedMessage = ChatMessage | { id: string; kind: 'streaming' }

type CapabilityContext = {
  items: Readonly<Ref<readonly ListedMessage[]>>
  streaming: Readonly<Ref<boolean>>
  writable: Readonly<Ref<boolean>>
  editing: Readonly<Ref<boolean>>
  followUps: Readonly<Ref<boolean>>
}

/** The follow-ups stored on a finished reply; anything else on its parts is a step, not a button. */
export const suggestionsFor = (item: ChatMessage) =>
  (item.parts ?? []).flatMap((part) => (part.type === 'suggestions' ? part.items : []))

/** The files the turn changed, listed under the reply rather than inside its words. */
export const changesFor = (item: ChatMessage) =>
  (item.parts ?? []).flatMap((part) => (part.type === 'changes' ? part.files : []))

/** The prompt that turn answered, which is what its diff reads its checkpoint by. */
export const changesSeqOf = (item: ChatMessage) =>
  (item.parts ?? []).findLast((part) => part.type === 'changes')?.seq ?? 0

/**
 * What a reader can do with a reply follows from three facts — whether it is the last one, whether
 * it says anything, and whether the conversation can still be changed — so each affordance is a
 * named combination of them rather than a condition written into the template.
 */
export const createMessageCapabilities = ({
  items,
  streaming,
  writable,
  editing,
  followUps,
}: CapabilityContext) => {
  // Only the last reply can be regenerated and only a prompt edited: both cut the conversation, and
  // a reply in flight would be cut by a run the main process is still holding.
  const lastReplyId = computed(() => {
    if (streaming.value) {
      return undefined
    }

    const last = items.value.at(-1)

    return last && !('kind' in last) && last.role === 'assistant' ? last.id : undefined
  })

  const lastPromptId = computed(() => {
    if (streaming.value) {
      return undefined
    }

    return items.value.findLast((item) => !('kind' in item) && item.role === 'user')?.id
  })

  const isLastReply = (item: ChatMessage) => lastReplyId.value === item.id

  /** A failed reply has no text to offer even when a partial one was streamed. */
  const hasReplyText = (item: ChatMessage) => !item.error && Boolean(item.content)

  const canCopyReply = (item: ChatMessage) => hasReplyText(item) && !item.interrupted

  const hasVariants = (item: ChatMessage) => (item.variantCount ?? 1) > 1

  const canRegenerate = (item: ChatMessage) => isLastReply(item) && writable.value

  /** Only a reply the reader stopped has a rest to write; one that ended on its own is done. */
  const canContinue = (item: ChatMessage) =>
    isLastReply(item) &&
    writable.value &&
    hasReplyText(item) &&
    !item.interrupted &&
    item.stopped === true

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

  const canEditPrompt = (item: ChatMessage) => lastPromptId.value === item.id && writable.value

  return {
    lastReplyId,
    lastPromptId,
    isLastReply,
    hasReplyText,
    canCopyReply,
    hasVariants,
    canRegenerate,
    canContinue,
    canForkReply,
    canShowSuggestions,
    canRewind,
    canEditPrompt,
  }
}
