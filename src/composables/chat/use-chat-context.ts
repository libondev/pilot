import type { ChatModelRef, ChatUsage, ModelChoice } from '../../../shared/chat/chat.js'
import type { MaybeRefOrGetter } from 'vue'
import { computed, toValue } from 'vue'
import { defaultModelMaxTokens } from '../../../shared/providers/model-provider-schema.js'

/**
 * How full one conversation's context is. A composable rather than module-level computeds: the
 * numbers belong to a conversation, so each caller derives its own from the session it holds.
 *
 * The window comes from the catalog rather than the session, because a model that lost its provider
 * is still referenced by the session but no longer listed.
 */

export type ChatContextUsage = {
  /** The model's window, or 0 while no model is picked or its provider is gone. */
  limit: number
  /** The newest measurement still above the last cut; absent when only the summary's estimate is left. */
  measured?: ChatUsage
  estimated: boolean
  used: number
  percent: number
}

/**
 * Only the fields the gauge reads, so a caller can pass a state snapshot as it is. A row is reduced
 * to its timestamp and usage rather than typed as `ChatMessage`, whose `parts` array is mutable and
 * would reject the readonly snapshot the renderer holds.
 */
export type ChatContextSource = {
  readonly model: ChatModelRef | null
  readonly messages: readonly { readonly createdAt: string; readonly usage?: ChatUsage }[]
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

  const maxTokens = computed(() => {
    const model = toValue(session)?.model

    return model
      ? (toValue(models).find(
          (entry) => entry.providerId === model.providerId && entry.modelId === model.modelId,
        )?.maxTokens ?? defaultModelMaxTokens)
      : 0
  })

  // Mirrors the main-process cut plan cheaply: the cut keeps the newest turn plus the fixed prefix
  // and pays a summary out of summaryBudget, so it only runs when that beats the no-op by
  // minReduction. Fewer than two complete replies above the point, or a saving under that bar, is a
  // guaranteed no-op.
  const compressible = computed(() => {
    const source = toValue(session)
    const point = source?.compaction

    if (!source) {
      return false
    }

    let latest: ChatUsage | undefined
    let previous: ChatUsage | undefined

    for (const message of source.messages) {
      if (!message.usage || message.usage.totalTokens <= 0) {
        continue
      }

      if (point && Date.parse(message.createdAt) <= Date.parse(point.compactedAt)) {
        continue
      }

      previous = latest
      latest = message.usage
    }

    if (!latest || !previous) {
      return false
    }

    const reserve = Math.max(1024, Math.round(limit.value * 0.03))
    const inputBudget = Math.max(0, limit.value - maxTokens.value - reserve)
    const summaryBudget = Math.max(1024, Math.round(inputBudget * 0.05))

    // estimateBefore - estimateAfter, where estimateAfter = fixed + summaryBudget + newest turn
    const saving =
      previous.totalTokens -
      (latest.context?.systemPrompt ?? 0) -
      (latest.context?.skills ?? 0) -
      (latest.context?.tools ?? 0) -
      summaryBudget

    return saving >= inputBudget * 0.1
  })

  return { limit, measured, estimated, used, percent, compressible }
}
