import type {
  ChatModelRef,
  ChatUsage,
  ChatUsageContext,
  ChatUsageTotals,
  ModelChoice,
} from '../../../shared/chat/chat.js'
import type { MaybeRefOrGetter } from 'vue'
import { computed, toValue } from 'vue'
import { sameModel } from '../../../shared/chat/chat.js'

/**
 * The overview the composer's popover shows: everything one conversation has sent and received, and
 * how much of that the provider served from its cache. Every figure adds up the whole log — a single
 * request only describes the tail it happened to append, which is not what an overview is asked.
 *
 * The window comes from the catalog rather than the session, because a model that lost its provider
 * is still referenced by the session but no longer listed. Whether a compaction would help is not
 * here: that plan belongs to the main process, which owns the cut, and guessing it twice is how the
 * two answers drifted apart.
 */

export type ChatContextUsage = {
  /** The model's window, or 0 while no model is picked or its provider is gone. */
  limit: number
  /** Prompt and output tokens of every request the conversation made. */
  used: number
  /** `used` against the window, held at 100 once the running total passes it. */
  percent: number
  /** What the prompt side of `used` was made of; with `output` it adds up to `used`. */
  breakdown: ChatUsageContext
  /** The output tokens inside `used`, which the prompt-side split does not carry. */
  output: number
  /** Share of the prompt tokens served from the provider's cache; absent until one request reports a prompt. */
  cachePercent?: number
  /** True while `used` is the estimate a compaction left behind, before any reply reports numbers. */
  estimated: boolean
}

/** Only the fields the sums read, so a caller can pass a state snapshot as it is. */
export type ChatContextSource = {
  readonly model: ChatModelRef | null
  readonly messages: readonly { readonly usage?: ChatUsage }[]
  readonly compaction?: { readonly estimatedTokens: number }
}

type Totals = {
  usage: ChatUsageTotals
  breakdown: ChatUsageContext
}

/**
 * Every request the conversation made, added up: the disjoint prompt buckets, the output, and what
 * the prompt was made of. A reply that ran tools asked several times and says so in `totals`; a row
 * stored before that was tracked falls back to its own last request.
 */
const totalsOf = (source: ChatContextSource): Totals => {
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  const breakdown = { systemPrompt: 0, skills: 0, tools: 0, messages: 0 }

  for (const message of source.messages) {
    const reported = message.usage

    if (!reported) {
      continue
    }

    const counted = reported.totals
    const split = counted?.context ?? reported.context

    usage.input += counted?.input ?? reported.input
    usage.cacheRead += counted?.cacheRead ?? reported.cacheRead
    usage.cacheWrite += counted?.cacheWrite ?? reported.cacheWrite
    usage.output += counted?.output ?? reported.output

    if (split) {
      breakdown.systemPrompt += split.systemPrompt
      breakdown.skills += split.skills
      breakdown.tools += split.tools
      breakdown.messages += split.messages
    }
  }

  return { usage, breakdown }
}

const emptyTotals = (): Totals => ({
  usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  breakdown: { systemPrompt: 0, skills: 0, tools: 0, messages: 0 },
})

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

  const totals = computed(() => {
    const source = toValue(session)

    return source ? totalsOf(source) : emptyTotals()
  })

  const prompt = computed(() => {
    const { input, cacheRead, cacheWrite } = totals.value.usage

    return input + cacheRead + cacheWrite
  })

  // The running total, so the gauge keeps filling as the conversation goes on; the estimate a
  // compaction leaves stands in only until the next reply reports numbers of its own
  const used = computed(() => {
    const measured = prompt.value + totals.value.usage.output

    return measured > 0 ? measured : (toValue(session)?.compaction?.estimatedTokens ?? 0)
  })

  const percent = computed(() =>
    limit.value > 0 ? Math.min(100, (used.value / limit.value) * 100) : 0,
  )

  const estimated = computed(() => prompt.value === 0 && toValue(session)?.compaction !== undefined)

  // The share of the conversation's prompt tokens that never had to be re-read. A first request has
  // nothing cached to read, so it reports 0% — the rate starts existing with that prompt.
  const cachePercent = computed(() =>
    prompt.value > 0 ? (totals.value.usage.cacheRead / prompt.value) * 100 : undefined,
  )

  return {
    limit,
    used,
    percent,
    breakdown: computed(() => totals.value.breakdown),
    output: computed(() => totals.value.usage.output),
    cachePercent,
    estimated,
  }
}
