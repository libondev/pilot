import type { ChatUsage } from '../../shared/chat/chat.js'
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
  // Kept only when the catalog prices the model: a zero would read as "this reply was free"
  ...(message.usage.cost?.total ? { cost: message.usage.cost.total } : {}),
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

/**
 * Splits the measured prompt into its fixed part (estimated) and the conversation itself (the
 * remainder), so the parts add up to the exact prompt the provider reported. pi-ai's adapters keep
 * `input`, `cacheRead` and `cacheWrite` disjoint, so their sum is the whole prompt: system prompt,
 * tool schemas and messages together.
 */
export const withContextBreakdown = (
  usage: ChatUsage | undefined,
  fixed: PromptSizes | undefined,
): ChatUsage | undefined => {
  if (!usage || !fixed) {
    return usage
  }

  const prompt = usage.input + usage.cacheRead + usage.cacheWrite

  if (prompt <= 0) {
    return usage
  }

  const skills = Math.min(fixed.skills, fixed.systemPrompt)

  return {
    ...usage,
    context: {
      systemPrompt: fixed.systemPrompt - skills,
      skills,
      tools: fixed.tools,
      messages: Math.max(0, prompt - fixed.systemPrompt - fixed.tools),
    },
  }
}
