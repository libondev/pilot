import type { ChatUsageRow } from '../../shared/chat/chat-store.js'
import type {
  ChatModelRef,
  ChatUsageOverview,
  ChatUsageOverviewSession,
  ChatUsage,
  ChatUsageContext,
} from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { AssistantMessage, Tool } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { modelValueOf, replyCostOf, promptTokensOf } from '../../shared/chat/chat.js'
import { zeroModelCost, type ModelCostRates } from '../../shared/providers/model-catalog.js'
import { lookupCatalogModels } from './model-catalog.js'

export const usageOf = (message: AssistantMessage): ChatUsage => ({
  input: message.usage.input,
  output: message.usage.output,
  cacheRead: message.usage.cacheRead,
  cacheWrite: message.usage.cacheWrite,
  totalTokens: message.usage.totalTokens,
})

const hasTotals = (totals: ChatUsage['totals'] | undefined) =>
  totals !== undefined &&
  (totals.input > 0 ||
    totals.cacheRead > 0 ||
    totals.cacheWrite > 0 ||
    totals.output > 0 ||
    (totals.requests?.length ?? 0) > 0)

/**
 * Uses the newest measured request rather than a zero-usage aborted tail, while preserving side-call
 * totals when the reply's own request never reported a prompt.
 */
export const replyUsageOf = (input: {
  measured?: AssistantMessage
  totals?: ChatUsage['totals']
  fixed?: PromptSizes
  requests?: number
  earlier?: ChatUsage
}): ChatUsage | undefined => {
  if (input.measured) {
    const base: ChatUsage = {
      ...usageOf(input.measured),
      ...(input.totals ? { totals: { ...input.totals } } : {}),
    }

    return withEarlierTotals(withContextBreakdown(base, input.fixed, input.requests), input.earlier)
  }

  if (hasTotals(input.totals)) {
    const base: ChatUsage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      totals: { ...input.totals! },
    }

    return withEarlierTotals(base, input.earlier)
  }

  return input.earlier
}

/** Only the declarations reach the wire; the tool objects also carry executable code. */
export const estimateToolsTokens = (tools: readonly Tool[]) =>
  estimateTextTokens(JSON.stringify(tools.map(toToolDeclaration)))

/** `skills` is a slice of the prompt text, not a fourth block. */
export type PromptSizes = {
  systemPrompt: number
  skills: number
  tools: number
}

/** `times` repeats the fixed part a request paid again. */
const splitOf = (prompt: number, fixed: PromptSizes, times = 1): ChatUsageContext => {
  const skills = Math.min(fixed.skills, fixed.systemPrompt)

  return {
    systemPrompt: (fixed.systemPrompt - skills) * times,
    skills: skills * times,
    tools: fixed.tools * times,
    messages: Math.max(0, prompt - (fixed.systemPrompt + fixed.tools) * times),
  }
}

/**
 * Splits a prompt into its fixed part (estimated) and the conversation itself (the remainder), so the
 * parts add up to the exact prompt the provider reported. pi-ai's adapters keep `input`, `cacheRead`
 * and `cacheWrite` disjoint, so their sum is the whole prompt.
 */
export const withContextBreakdown = (
  usage: ChatUsage | undefined,
  fixed: PromptSizes | undefined,
  requests = 1,
): ChatUsage | undefined => {
  if (!usage || !fixed) {
    return usage
  }

  const prompt = promptTokensOf(usage)

  if (prompt <= 0) {
    return usage
  }

  const context = splitOf(prompt, fixed)
  const totals = usage.totals

  if (!totals) {
    return { ...usage, context }
  }

  return {
    ...usage,
    context,
    totals: {
      ...totals,
      context: splitOf(promptTokensOf(totals), fixed, requests),
    },
  }
}

const sumContext = (a: ChatUsageContext, b: ChatUsageContext): ChatUsageContext => ({
  systemPrompt: a.systemPrompt + b.systemPrompt,
  skills: a.skills + b.skills,
  tools: a.tools + b.tools,
  messages: a.messages + b.messages,
})

export const withEarlierTotals = (
  usage: ChatUsage | undefined,
  earlier: ChatUsage | undefined,
): ChatUsage | undefined => {
  const prior: ChatUsage['totals'] = earlier?.totals ?? earlier
  const priorImages = prior?.imageOutput

  if (!usage?.totals || !prior) {
    return usage
  }

  const requests = [...(prior.requests ?? []), ...(usage.totals.requests ?? [])]

  return {
    ...usage,
    totals: {
      input: usage.totals.input + prior.input,
      cacheRead: usage.totals.cacheRead + prior.cacheRead,
      cacheWrite: usage.totals.cacheWrite + prior.cacheWrite,
      output: usage.totals.output + prior.output,
      ...(usage.totals.imageOutput !== undefined || priorImages !== undefined
        ? { imageOutput: (usage.totals.imageOutput ?? 0) + (priorImages ?? 0) }
        : {}),
      ...(usage.totals.context && prior.context
        ? { context: sumContext(usage.totals.context, prior.context) }
        : {}),
      ...(requests.length ? { requests } : {}),
    },
  }
}

export const usageOverview = async (
  rows: ChatUsageRow[],
  providers: ModelProvider[],
): Promise<ChatUsageOverview> => {
  const rates = new Map<string, ModelCostRates>()
  for (const provider of providers) {
    for (const model of provider.models) {
      if (model.cost) {
        rates.set(modelValueOf({ providerId: provider.id, modelId: model.id }), model.cost)
      }
    }
  }

  const missing = new Map<string, ChatModelRef>()
  const include = (model: ChatModelRef) => {
    const key = modelValueOf(model)
    if (model.modelId && !rates.has(key)) {
      missing.set(key, model)
    }
  }

  for (const row of rows) {
    include(row.model)
    for (const request of row.values.requests ?? []) {
      if (request.model) {
        include(request.model)
      }
    }
  }

  await Promise.all(
    Array.from(missing, async ([key, model]) => {
      const [entry] = await lookupCatalogModels({
        ids: [model.modelId],
        hints: { providerId: model.providerId },
      })
      if (entry?.cost) {
        rates.set(key, entry.cost)
      }
    }),
  )

  const ratesOf = (model: ChatModelRef) => rates.get(modelValueOf(model)) ?? zeroModelCost
  const sessions = new Map<string, ChatUsageOverviewSession>()

  for (const row of rows) {
    const entry = sessions.get(row.id) ?? {
      id: row.id,
      title: row.title,
      model: row.model,
      archived: row.archived,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }

    entry.input += row.values.input
    entry.output += row.values.output
    entry.cacheRead += row.values.cacheRead
    entry.cacheWrite += row.values.cacheWrite
    entry.cost += replyCostOf(row.values, ratesOf(row.model), ratesOf)
    sessions.set(row.id, entry)
  }

  const list = [...sessions.values()]

  return {
    sessions: list,
    totalCost: list.reduce((sum, entry) => sum + entry.cost, 0),
    totalTokens: list.reduce(
      (sum, entry) => sum + entry.input + entry.output + entry.cacheRead + entry.cacheWrite,
      0,
    ),
  }
}
