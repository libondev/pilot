import type { ChatUsage, ChatUsageContext } from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { skillsHint } from './skills.js'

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

/**
 * The skills block is part of the prompt text, and a frozen prompt is replayed without rebuilding
 * it, so the estimate is taken again here for the split. Unreadable sources cost the slice, not the
 * run.
 */
export const estimateSkillsTokens = (roots: readonly NamedRoot[]) => {
  try {
    return estimateTextTokens(skillsHint(roots))
  } catch {
    return 0
  }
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

  const prompt = usage.input + usage.cacheRead + usage.cacheWrite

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
      context: splitOf(totals.input + totals.cacheRead + totals.cacheWrite, fixed, requests),
    },
  }
}
