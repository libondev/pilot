import type { ChatUsage, ChatUsageContext } from '../../shared/chat/chat.js'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { promptTokensOf } from '../../shared/chat/chat.js'

/**
 * What a request cost and what it was made of. Split out of the run engine because none of it touches
 * the run: every function here is a conversion between what the provider reported and what the
 * renderer draws.
 */

export const usageOf = (message: AssistantMessage): ChatUsage => ({
  input: message.usage.input,
  output: message.usage.output,
  cacheRead: message.usage.cacheRead,
  cacheWrite: message.usage.cacheWrite,
  totalTokens: message.usage.totalTokens,
})

/** Only the fields a provider serialises reach the wire; the tool objects also carry executable code. */
export const estimateToolsTokens = (
  tools: { name: string; description: string; parameters: unknown }[],
) =>
  estimateTextTokens(
    JSON.stringify(
      tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
    ),
  )

/** The fixed part of a request. `skills` is a slice of the prompt text, not a fourth block. */
export type PromptSizes = {
  systemPrompt: number
  skills: number
  tools: number
}

/** One prompt split into what it was made of; `times` repeats the fixed part a request paid again. */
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
 * and `cacheWrite` disjoint, so their sum is the whole prompt: system prompt, tool schemas and
 * messages together. `requests` gives the same split for the reply's summed rounds.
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

/**
 * A continued reply's row already holds the rounds of the answer it extends, and the run that
 * appends to it only knows its own. The totals describe every request the reply made, so the earlier
 * ones are added; the last-request fields stay those of the request that just finished.
 *
 * A row stored before the rounds were summed has no totals, and its own fields are the fallback the
 * reader uses too.
 */
export const withEarlierTotals = (
  usage: ChatUsage | undefined,
  earlier: ChatUsage | undefined,
): ChatUsage | undefined => {
  const prior = earlier?.totals ?? earlier

  if (!usage?.totals || !prior) {
    return usage
  }

  const requests = [...(earlier?.totals?.requests ?? []), ...(usage.totals.requests ?? [])]

  return {
    ...usage,
    totals: {
      input: usage.totals.input + prior.input,
      cacheRead: usage.totals.cacheRead + prior.cacheRead,
      cacheWrite: usage.totals.cacheWrite + prior.cacheWrite,
      output: usage.totals.output + prior.output,
      ...(usage.totals.context && prior.context
        ? { context: sumContext(usage.totals.context, prior.context) }
        : {}),
      ...(requests.length ? { requests } : {}),
    },
  }
}
