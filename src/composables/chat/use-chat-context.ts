import type {
  ChatModelRef,
  ChatUsage,
  ChatUsageContext,
  ModelChoice,
} from '../../../shared/chat/chat.js'
import type { ModelCostRates } from '../../../shared/providers/model-catalog.js'
import type { MaybeRefOrGetter } from 'vue'
import { computed, ref, toValue } from 'vue'
import { modelValueOf, promptTokensOf, replyCostOf, sameModel } from '../../../shared/chat/chat.js'
import { zeroModelCost } from '../../../shared/providers/model-catalog.js'
import { lookupModelCost } from '../../settings/model-limits.js'

/** What the composer's popover shows: the newest measured prompt plus its output. */
export type ChatContextUsage = {
  limit: number
  /** The newest request's prompt and output, or the estimate a compaction left behind. */
  used: number
  percent: number
  breakdown: ChatUsageContext
  output: number
  /** Share of this reply's prompts the cache served; absent on a first reply that read nothing. */
  cachePercent?: number
  /** What every reply in the conversation cost at its own model's prices, in USD. */
  cost: number
  /** `used` is the estimate a compaction left behind, not a measured request. */
  estimated: boolean
}

/** Only the fields read here, so a state snapshot can be passed as it is. */
export type ChatContextSource = {
  readonly model: ChatModelRef | null
  readonly messages: readonly {
    readonly seq: number
    readonly usage?: ChatUsage
    readonly model?: ChatModelRef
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

  const prompt = computed(() => (usage.value ? promptTokensOf(usage.value) : 0))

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

  const cachePercent = computed(() => {
    const measured = usage.value

    if (!measured) {
      return undefined
    }

    const totals = measured.totals ?? measured
    const prompt = promptTokensOf(totals)

    if (prompt <= 0) {
      return undefined
    }

    const first = toValue(session)?.messages.find((message) => message.usage)

    if (totals.cacheRead === 0 && latest.value?.seq === first?.seq) {
      return undefined
    }

    return (totals.cacheRead / prompt) * 100
  })

  // Each reply remembers the model that wrote it, so a conversation that switched models is priced
  // per reply. A saved price wins, else the catalog. A row from before the model was stored is free.
  const catalogCosts = ref(new Map<string, ModelCostRates>())
  const lookedUp = new Set<string>()

  const costKey = (model: ChatModelRef) => modelValueOf(model)

  /** A saved price wins, else the catalog, else free: the same order the reply's own model uses. */
  const ratesOf = (model: ChatModelRef): ModelCostRates => {
    const choice = toValue(models).find((entry) => sameModel(entry, model))

    return choice?.cost ?? catalogCosts.value.get(costKey(model)) ?? zeroModelCost
  }

  const cost = computed(() => {
    const source = toValue(session)

    if (!source) {
      return 0
    }

    return source.messages.reduce((total, message) => {
      const totals = message.usage?.totals ?? message.usage
      const model = message.model

      if (!totals || !model) {
        return total
      }

      return total + replyCostOf(totals, ratesOf(model), ratesOf)
    }, 0)
  })

  const loadCatalogCosts = async () => {
    const source = toValue(session)

    if (!source) {
      return
    }

    const catalog = toValue(models)
    const wanted = new Map<string, ChatModelRef>()

    /** A call a tool made names its own model, and needs that model's price too. */
    const want = (model: ChatModelRef) => {
      const key = costKey(model)
      const choice = catalog.find((entry) => sameModel(entry, model))

      if (!choice?.cost && !catalogCosts.value.has(key) && !lookedUp.has(key)) {
        wanted.set(key, model)
      }
    }

    for (const message of source.messages) {
      if (message.model) {
        want(message.model)
      }

      for (const request of message.usage?.totals?.requests ?? []) {
        if (request.model) {
          want(request.model)
        }
      }
    }

    if (wanted.size === 0) {
      return
    }

    const found = await Promise.all(
      [...wanted].map(async ([key, model]) => {
        lookedUp.add(key)

        try {
          return [
            key,
            await lookupModelCost(model.modelId, { providerId: model.providerId }),
          ] as const
        } catch {
          return [key, undefined] as const
        }
      }),
    )
    const next = new Map(catalogCosts.value)

    for (const [key, cost] of found) {
      if (cost) {
        next.set(key, cost)
      }
    }

    catalogCosts.value = next
  }

  return {
    limit,
    used,
    percent,
    usage,
    breakdown: computed(() => usage.value?.context ?? emptyContext()),
    output,
    cachePercent,
    cost,
    loadCatalogCosts,
    estimated,
  }
}
