import type { CompactionConfig, ContextBudget } from '../../../shared/chat/chat-budget.js'
import type {
  ChatHistory,
  ChatModelRef,
  ChatUsage,
  ChatUsageContext,
  ChatUsageRow,
  ChatUsageTotals,
  ModelChoice,
} from '../../../shared/chat/chat.js'
import type { ModelCostRates } from '../../../shared/providers/model-catalog.js'
import type { MaybeRefOrGetter } from 'vue'
import { isNil } from 'pxd/utils/is'
import { computed, getCurrentScope, onScopeDispose, shallowRef, toValue } from 'vue'
import { resolveContextBudget } from '../../../shared/chat/chat-budget.js'
import {
  modelValueOf,
  promptTokensOf,
  replyCostPartsOf,
  replyPredatesCompaction,
} from '../../../shared/chat/chat.js'
import { zeroModelCost } from '../../../shared/providers/model-catalog.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { lookupModelMeta } from '../../settings/model-limits.js'

/** Only the fields read here, so a state snapshot can be passed as it is. */
type ChatContextSource = {
  readonly model: ChatModelRef | null
  readonly messages: readonly {
    readonly seq: number
    readonly createdAt: string
    readonly usage?: ChatUsage
    readonly model?: ChatModelRef
  }[]
  readonly compaction?: {
    readonly compactedSeq: number
    readonly compactedAt: string
    readonly estimatedTokens: number
  }
  readonly sideUsage?: ChatUsageTotals
  readonly history?: Pick<ChatHistory, 'entries'>
}

const emptyContext = (): ChatUsageContext => ({
  systemPrompt: 0,
  skills: 0,
  tools: 0,
  messages: 0,
})

const hasMeasuredPrompt = (usage: ChatUsage | undefined) =>
  usage !== undefined && promptTokensOf(usage) > 0

const messagesOf = (source: ChatContextSource) => source.history?.entries ?? source.messages

const latestUsageOf = (source: ChatContextSource) => {
  const messages = messagesOf(source)

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]

    if (hasMeasuredPrompt(message.usage)) {
      return message
    }
  }

  return undefined
}

export const useChatContext = (
  session: MaybeRefOrGetter<ChatContextSource | undefined>,
  models: MaybeRefOrGetter<readonly ModelChoice[]>,
  compactionSettings?: MaybeRefOrGetter<CompactionConfig | undefined>,
  subagentRows?: MaybeRefOrGetter<readonly ChatUsageRow[] | undefined>,
) => {
  const modelsByKey = computed(
    () => new Map(toValue(models).map((entry) => [modelValueOf(entry), entry])),
  )

  const choice = computed(() => {
    const model = toValue(session)?.model

    return model ? modelsByKey.value.get(modelValueOf(model)) : undefined
  })

  const limit = computed(() => choice.value?.contextWindow ?? 0)

  const budget = computed<ContextBudget | null>(() => {
    const found = choice.value

    if (!found || found.contextWindow <= 0) {
      return null
    }

    return resolveContextBudget({
      contextWindow: found.contextWindow,
      maxTokens: found.maxTokens,
      settings: toValue(compactionSettings),
    })
  })

  /** The share of the window where a run compacts before its request; the gauge warns from here. */
  const compactAtPercent = computed(() => {
    const active = budget.value

    if (!active || active.autoEnabled === false || active.contextWindow <= 0) {
      return 0
    }

    return (active.trigger / active.contextWindow) * 100
  })

  const latest = computed(() => {
    const source = toValue(session)

    return source ? latestUsageOf(source) : undefined
  })

  const compaction = computed(() => toValue(session)?.compaction)

  // A reply measured before the cut describes a prompt the summary replaced; the estimate stands in
  // until a reply lands after it.
  const summarized = computed(() => {
    const point = compaction.value
    const last = latest.value

    return point ? !last || replyPredatesCompaction(last, point) : false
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

  const estimated = computed(() => used.value > 0 && prompt.value === 0 && !isNil(compaction.value))

  const cachePercent = computed(() => {
    const measured = usage.value

    if (!measured) {
      return undefined
    }

    const totals = measured.totals

    if (!totals) {
      return undefined
    }

    const prompt = promptTokensOf(totals)

    if (prompt <= 0) {
      return undefined
    }

    const source = toValue(session)
    const first = source
      ? messagesOf(source).find((message) => hasMeasuredPrompt(message.usage))
      : undefined

    if (totals.cacheRead === 0 && latest.value?.seq === first?.seq) {
      return undefined
    }

    return (totals.cacheRead / prompt) * 100
  })

  const cachePercentText = computed(() => {
    const value = cachePercent.value

    // Truncated to one decimal, so a below-100 hit rate never reads as 100.0
    return value === undefined ? undefined : (Math.floor(value * 10 + 1e-9) / 10).toFixed(1)
  })

  // Each reply remembers the model that wrote it, so a conversation that switched models is priced
  // per reply. A saved price wins, else the catalog.
  const catalogCosts = shallowRef(new Map<string, ModelCostRates>())
  const lookedUp = new Set<string>()
  let releaseCatalog: (() => void) | undefined
  let catalogGeneration = 0

  const costKey = (model: ChatModelRef) => modelValueOf(model)

  /** A saved price wins, else the catalog, else free: the same order the reply's own model uses. */
  const ratesOf = (model: ChatModelRef): ModelCostRates => {
    const key = costKey(model)
    const entry = modelsByKey.value.get(key)

    return entry?.cost ?? catalogCosts.value.get(key) ?? zeroModelCost
  }

  const costs = computed(() => {
    const parts = { conversation: 0, tools: 0, subagents: 0 }
    const source = toValue(session)

    if (!source) {
      return parts
    }

    for (const message of messagesOf(source)) {
      const totals = message.usage?.totals
      const model = message.model

      if (!totals || !model) {
        continue
      }

      const reply = replyCostPartsOf(totals, ratesOf(model), ratesOf)
      parts.conversation += reply.conversation
      parts.tools += reply.tools
    }

    // Session-level calls (auto titles, follow-up suggestions) are model calls no reply made.
    const sideUsage = source.sideUsage

    if (sideUsage) {
      const side = replyCostPartsOf(
        sideUsage,
        source.model ? ratesOf(source.model) : zeroModelCost,
        ratesOf,
      )
      parts.tools += side.conversation + side.tools
    }

    for (const row of toValue(subagentRows) ?? []) {
      const subagent = replyCostPartsOf(row.values, ratesOf(row.model), ratesOf)
      parts.subagents += subagent.conversation + subagent.tools
    }

    return parts
  })

  const conversationCost = computed(() => costs.value.conversation)
  const toolCost = computed(() => costs.value.tools)
  const subagentCost = computed(() => costs.value.subagents)
  const cost = computed(() => costs.value.conversation + costs.value.tools + costs.value.subagents)

  const loadCatalogCosts = async () => {
    // A refresh finishing after the lookups failed can turn them into hits, and a late reply from
    // the old copy must not reprice the conversation.
    releaseCatalog ??= api?.models.onCatalogUpdated(() => {
      catalogGeneration += 1
      lookedUp.clear()
      void loadCatalogCosts()
    })

    const source = toValue(session)

    if (!source) {
      return
    }

    const generation = catalogGeneration
    const catalog = modelsByKey.value
    const wanted = new Map<string, ChatModelRef>()

    /** A call a tool made names its own model, and needs that model's price too. */
    const want = (model: ChatModelRef) => {
      const key = costKey(model)
      const choice = catalog.get(key)

      if (!choice?.cost && !catalogCosts.value.has(key) && !lookedUp.has(key)) {
        wanted.set(key, model)
      }
    }

    for (const message of messagesOf(source)) {
      if (message.model) {
        want(message.model)
      }

      for (const request of message.usage?.totals?.requests ?? []) {
        if (request.model) {
          want(request.model)
        }
      }
    }

    for (const request of source.sideUsage?.requests ?? []) {
      if (request.model) {
        want(request.model)
      }
    }

    for (const row of toValue(subagentRows) ?? []) {
      want(row.model)

      for (const request of row.values.requests ?? []) {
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
          const meta = await lookupModelMeta(model.modelId, { providerId: model.providerId })

          return [key, meta?.cost] as const
        } catch {
          return [key, undefined] as const
        }
      }),
    )

    if (generation !== catalogGeneration) {
      return
    }

    const next = new Map(catalogCosts.value)

    for (const [key, cost] of found) {
      if (cost) {
        next.set(key, cost)
      }
    }

    catalogCosts.value = next
  }

  if (getCurrentScope()) {
    onScopeDispose(() => releaseCatalog?.())
  }

  return {
    limit,
    budget,
    compactAtPercent,
    used,
    percent,
    usage,
    breakdown: computed(() => usage.value?.context ?? emptyContext()),
    output,
    cachePercentText,
    cost,
    conversationCost,
    toolCost,
    subagentCost,
    loadCatalogCosts,
    estimated,
  }
}
