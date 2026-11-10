import type {
  ChatModelRef,
  ChatUsage,
  ChatUsageContext,
  ModelChoice,
} from '../../../shared/chat/chat.js'
import type { MaybeRefOrGetter } from 'vue'
import { computed, toValue } from 'vue'
import { sameModel } from '../../../shared/chat/chat.js'

/**
 * What the composer's popover shows: the newest request's prompt plus its output, because that is
 * what the next request sends. The window comes from the catalog so a session whose provider is
 * gone still has a limit; whether a compaction would help is decided by the main process.
 */
export type ChatContextUsage = {
  /** The model's window, or 0 when no model is picked or its provider is gone. */
  limit: number
  /** The newest request's prompt and output, or the estimate a compaction left behind. */
  used: number
  percent: number
  /** The prompt side of `used`; with `output` it adds up to `used`. */
  breakdown: ChatUsageContext
  output: number
  /** Share of the prompt served from cache; absent until a request reports a prompt. */
  cachePercent?: number
  /** `used` is the estimate a compaction left behind, not a measured request. */
  estimated: boolean
}

/** Only the fields read here, so a state snapshot can be passed as it is. */
export type ChatContextSource = {
  readonly model: ChatModelRef | null
  readonly messages: readonly {
    readonly seq: number
    readonly usage?: ChatUsage
  }[]
  readonly compaction?: {
    readonly compactedSeq: number
    readonly estimatedTokens: number
  }
}

const emptyContext = (): ChatUsageContext => ({
  systemPrompt: 0,
  skills: 0,
  tools: 0,
  messages: 0,
})

/** The newest reply that measured a prompt; its usage is the context the next request sends. */
const latestUsageOf = (source: ChatContextSource) => {
  for (let index = source.messages.length - 1; index >= 0; index -= 1) {
    const message = source.messages[index]

    if (message.usage) {
      return message
    }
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
      ? (toValue(models).find((entry) => sameModel(entry, model))?.contextWindow ?? 0)
      : 0
  })

  const latest = computed(() => {
    const source = toValue(session)

    return source ? latestUsageOf(source) : undefined
  })

  const compaction = computed(() => toValue(session)?.compaction)

  // A reply at or below the cut measured a prompt the summary replaced; the estimate stands in
  // until a reply lands after it.
  const summarized = computed(() => {
    const point = compaction.value

    return point ? !latest.value || latest.value.seq <= point.compactedSeq : false
  })

  const usage = computed(() => (summarized.value ? undefined : latest.value?.usage))

  const prompt = computed(() =>
    usage.value ? usage.value.input + usage.value.cacheRead + usage.value.cacheWrite : 0,
  )

  const output = computed(() => usage.value?.output ?? 0)

  const used = computed(() => {
    const measured = prompt.value + output.value

    return measured > 0 ? measured : (compaction.value?.estimatedTokens ?? 0)
  })

  const percent = computed(() =>
    limit.value > 0 ? Math.min(100, (used.value / limit.value) * 100) : 0,
  )

  const estimated = computed(
    () => used.value > 0 && prompt.value === 0 && compaction.value !== undefined,
  )

  // The share of the newest prompt served from cache; a first request has nothing to read yet.
  const cachePercent = computed(() =>
    usage.value && prompt.value > 0
      ? (usage.value.cacheRead / prompt.value) * 100
      : undefined,
  )

  return {
    limit,
    used,
    percent,
    breakdown: computed(() => usage.value?.context ?? emptyContext()),
    output,
    cachePercent,
    estimated,
  }
}
