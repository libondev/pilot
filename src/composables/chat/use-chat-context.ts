import type { ChatModelRef, ChatUsage, ModelChoice } from '../../../shared/chat/chat.js'
import type { MaybeRefOrGetter } from 'vue'
import { computed, toValue } from 'vue'

/**
 * How full one conversation's context is. A composable rather than module-level computeds: the
 * numbers belong to a conversation, so each caller derives its own from the session it holds.
 *
 * The window comes from the catalog rather than the session, because a model that lost its provider
 * is still referenced by the session but no longer listed. Whether a compaction would help is not
 * here: that plan belongs to the main process, which owns the cut, and guessing it twice is how the
 * two answers drifted apart.
 */

export type ChatContextUsage = {
  /** The model's window, or 0 while no model is picked or its provider is gone. */
  limit: number
  /** The newest measurement still above the last cut; absent when only the summary's estimate is left. */
  measured?: ChatUsage
  estimated: boolean
  used: number
  percent: number
  /** What the conversation has cost so far, in US dollars; 0 when no reply carried a price. */
  cost: number
}

/**
 * Only the fields the gauge reads, so a caller can pass a state snapshot as it is. A row is reduced
 * to its timestamp and usage rather than typed as `ChatMessage`, whose `parts` array is mutable and
 * would reject the readonly snapshot the renderer holds.
 */
export type ChatContextSource = {
  readonly model: ChatModelRef | null
  readonly messages: readonly {
    readonly createdAt: string
    readonly usage?: ChatUsage
    readonly parts?: readonly {
      readonly type: string
      readonly usage?: ChatUsage
    }[]
  }[]
  readonly compaction?: { readonly compactedAt: string; readonly estimatedTokens: number }
}

/**
 * The newest measurement above the last cut. After a manual compaction the history keeps its old
 * usage, and reading it as the current size would undo the compression on screen until the next
 * reply lands.
 */
const measuredOf = (source: ChatContextSource): ChatUsage | undefined => {
  const compaction = source.compaction

  for (let index = source.messages.length - 1; index >= 0; index -= 1) {
    const message = source.messages[index]

    if (!message?.usage || message.usage.totalTokens <= 0) {
      continue
    }

    if (compaction && Date.parse(message.createdAt) <= Date.parse(compaction.compactedAt)) {
      return undefined
    }

    return message.usage
  }

  return undefined
}

export const useChatContext = (
  session: MaybeRefOrGetter<ChatContextSource | undefined>,
  models: MaybeRefOrGetter<readonly ModelChoice[]>,
) => {
  const limit = computed(() => {
    const model = toValue(session)?.model

    return model
      ? (toValue(models).find(
          (entry) => entry.providerId === model.providerId && entry.modelId === model.modelId,
        )?.contextWindow ?? 0)
      : 0
  })

  const measured = computed(() => {
    const source = toValue(session)

    return source ? measuredOf(source) : undefined
  })

  const estimated = computed(() => !measured.value && toValue(session)?.compaction !== undefined)

  const used = computed(
    () => measured.value?.totalTokens ?? toValue(session)?.compaction?.estimatedTokens ?? 0,
  )

  const percent = computed(() => (limit.value > 0 ? (used.value / limit.value) * 100 : 0))

  // Every reply that carried a price, including the ones above the last cut: the bill is history,
  // not context, so compaction does not reset it. A sub-agent's work is priced on its tool part,
  // because its tokens never appear in the conversation's own usage.
  const cost = computed(
    () =>
      toValue(session)?.messages.reduce(
        (sum, message) =>
          sum +
          (message.usage?.cost ?? 0) +
          (message.parts ?? []).reduce(
            (partSum, part) => partSum + (part.type === 'tool' ? (part.usage?.cost ?? 0) : 0),
            0,
          ),
        0,
      ) ?? 0,
  )

  return { limit, measured, estimated, used, percent, cost }
}
