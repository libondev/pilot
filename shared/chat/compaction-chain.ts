/**
 * How a conversation's folded history is stored and replayed. A segment is written once and never
 * rewritten: folding an earlier summary again is how early facts get squeezed out of it, and untouched
 * bytes are bytes a provider can still serve from its cache.
 */

import type { ContextBudget } from './chat-budget.js'
import type { ChatCompactionSegment, ChatContextCompaction } from './chat.js'
import type { UserMessage } from '@earendil-works/pi-ai'
import { estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate'

/** The advisor recognises it to keep the summary when it cuts to the newest turns. */
export const compactionSummaryPrefix =
  'The conversation history before this point was compacted into the following summary:'

/**
 * `append` asks only for the range after the last segment. `fold` rewrites the segments themselves,
 * and is used only when the chain has outgrown what it may cost.
 */
export type SummaryMode = 'append' | 'fold'

/**
 * The wrapper makes the model read it as history rather than a request, and the segments stay in
 * order inside one message so the prompt keeps the shape it has with a single summary. The timestamp
 * is the stored time of the newest segment, never `Date.now()`: the bytes must be identical between
 * turns, and an older anchor stops counting in the estimate.
 */
export const summaryMessage = (compaction: ChatContextCompaction): UserMessage => ({
  role: 'user',
  content: [
    compactionSummaryPrefix,
    ...compaction.segments.map((segment) => `<summary>\n${segment.summary}\n</summary>`),
  ].join('\n\n'),
  timestamp: Date.parse(compaction.compactedAt) || 0,
})

/** What the chain already costs in a request, before the next segment is written. */
export const chainTokensOf = (compaction: ChatContextCompaction | undefined) =>
  compaction ? estimateMessageTokens(summaryMessage(compaction)) : 0

/**
 * What the next compaction costs, and whether it may append. Folding every time is what re-compresses
 * early facts away, so it waits until the whole chain has passed its ceiling.
 */
export const summaryPlanOf = (
  compaction: ChatContextCompaction | undefined,
  budget: ContextBudget,
): { mode: SummaryMode; summaryTokens: number } => {
  const chainTokens = chainTokensOf(compaction)

  if (compaction && chainTokens + budget.summaryBudget > budget.summaryLimit) {
    return { mode: 'fold', summaryTokens: budget.summaryBudget }
  }

  return { mode: 'append', summaryTokens: chainTokens + budget.summaryBudget }
}

/** The chain the new segment joins; a fold replaces it whole, because that summary covers everything. */
export const chainAfter = (
  compaction: ChatContextCompaction | undefined,
  segment: ChatCompactionSegment,
  mode: SummaryMode,
): readonly ChatCompactionSegment[] =>
  mode === 'fold' || !compaction ? [segment] : [...compaction.segments, segment]
