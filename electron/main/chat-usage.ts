import type {
  ChatModelRef,
  ChatUsageEntry,
  ChatUsageOverview,
  ChatUsageOverviewSession,
  ChatUsageRequest,
  ChatUsage,
  ChatUsageContext,
  ChatUsageRow,
} from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { Api, AssistantMessage, Model, Tool } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { modelValueOf, promptTokensOf, usageCostOf } from '../../shared/chat/chat.js'
import { zeroModelCost, type ModelCostRates } from '../../shared/providers/model-catalog.js'
import { lookupCatalogModels } from './model-catalog.js'

export const usageRequestOf = (
  model: Model<Api>,
  usage: AssistantMessage['usage'],
): ChatUsageRequest | undefined => {
  if (promptTokensOf(usage) === 0 && usage.totalTokens === 0) {
    return undefined
  }

  return {
    input: usage.input,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    output: usage.output,
    ...(usage.imageOutput !== undefined ? { imageOutput: usage.imageOutput } : {}),
    model: { providerId: model.provider, modelId: model.id },
    totalTokens: usage.totalTokens,
  }
}

const usageOf = (message: AssistantMessage): ChatUsage => ({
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
const withContextBreakdown = (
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

const withEarlierTotals = (
  usage: ChatUsage | undefined,
  earlier: ChatUsage | undefined,
): ChatUsage | undefined => {
  const prior = earlier?.totals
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
  const names = new Map<string, { providerName: string; modelName: string }>()

  for (const provider of providers) {
    for (const model of provider.models) {
      const key = modelValueOf({ providerId: provider.id, modelId: model.id })

      if (model.cost) {
        rates.set(key, model.cost)
      }

      names.set(key, { providerName: provider.name, modelName: model.name || model.id })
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

  const providersById = new Map(providers.map((provider) => [provider.id, provider] as const))

  await Promise.all(
    Array.from(missing, async ([key, model]) => {
      const provider = providersById.get(model.providerId)
      const [entry] = await lookupCatalogModels({
        ids: [model.modelId],
        hints: {
          providerId: model.providerId,
          baseUrl: provider?.baseUrl,
          protocol: provider?.protocol,
        },
      })
      if (entry?.cost) {
        rates.set(key, entry.cost)
      }
      if (entry?.name && !names.has(key)) {
        names.set(key, { providerName: model.providerId, modelName: entry.name })
      }
    }),
  )

  const ratesOf = (model: ChatModelRef) => rates.get(modelValueOf(model)) ?? zeroModelCost
  const nameOf = (model: ChatModelRef) =>
    names.get(modelValueOf(model)) ?? {
      providerName: model.providerId,
      modelName: model.modelId || model.providerId,
    }
  const sessions = new Map<string, ChatUsageOverviewSession>()
  const entries: ChatUsageEntry[] = []

  const push = (
    row: ChatUsageRow,
    model: ChatModelRef,
    usage: Pick<ChatUsageRequest, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>,
    cost: number,
  ) => {
    if (!usage.input && !usage.output && !usage.cacheRead && !usage.cacheWrite) {
      return
    }

    entries.push({
      sessionId: row.id,
      usedAt: row.usedAt,
      model,
      ...nameOf(model),
      ...usage,
      cost,
    })
  }

  for (const row of rows) {
    if (!sessions.has(row.id)) {
      sessions.set(row.id, {
        id: row.id,
        ...(row.parentSessionId ? { parentSessionId: row.parentSessionId } : {}),
        containerId: row.containerId,
        title: row.title,
        archived: row.archived,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })
    }

    const toolRequests = (row.values.requests ?? []).filter(
      (request): request is ChatUsageRequest & { model: ChatModelRef } =>
        request.model !== undefined,
    )
    const sumOf = (field: 'input' | 'output' | 'cacheRead' | 'cacheWrite') =>
      toolRequests.reduce((sum, request) => sum + request[field], 0)
    // What the reply itself spent, at the model that answered it: the same split the price uses.
    const own = {
      input: Math.max(0, row.values.input - sumOf('input')),
      output: Math.max(0, row.values.output - sumOf('output')),
      cacheRead: Math.max(0, row.values.cacheRead - sumOf('cacheRead')),
      cacheWrite: Math.max(0, row.values.cacheWrite - sumOf('cacheWrite')),
    }

    push(row, row.model, own, usageCostOf(own, ratesOf(row.model)))

    for (const request of toolRequests) {
      push(row, request.model, request, usageCostOf(request, ratesOf(request.model)))
    }
  }

  return { sessions: [...sessions.values()], entries }
}
