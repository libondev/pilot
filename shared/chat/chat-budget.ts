/**
 * How much of a model's window a request may fill, and where compaction sits relative to it.
 *
 * The one place these numbers live: the main process compacts with them, and the renderer decides
 * whether the "condense" button would do anything with them. A second copy of the arithmetic drifts
 * the moment one side is tuned, and the button then either lies or refuses to offer a compaction
 * that would have worked.
 */
export type ContextBudget = {
  contextWindow: number
  maxTokens: number
  /** Tokens a request's prompt may occupy before compaction is worth it. */
  inputBudget: number
  /** Tokens the summary itself may take, paid out of the same window. */
  summaryBudget: number
  /** Estimated input at which a run compacts before its request. */
  trigger: number
  /** What the fixed prefix, the summary and the retained messages may add up to after a cut. */
  target: number
  /** A cut that does not lower the estimate this much is not worth a summary request. */
  minReduction: number
}

/** Room kept below the window so the reply never eats into its own answer, whatever the window. */
const minReserve = 1024

const reserveRatio = 0.03
const summaryRatio = 0.05
const triggerRatio = 0.8
const targetRatio = 0.6
const minReductionRatio = 0.1

export const contextBudgetOf = (contextWindow: number, maxTokens: number): ContextBudget => {
  const reserve = Math.max(minReserve, Math.round(contextWindow * reserveRatio))
  const inputBudget = Math.max(0, contextWindow - maxTokens - reserve)

  return {
    contextWindow,
    maxTokens,
    inputBudget,
    summaryBudget: Math.max(minReserve, Math.round(inputBudget * summaryRatio)),
    trigger: Math.round(inputBudget * triggerRatio),
    target: Math.round(inputBudget * targetRatio),
    minReduction: Math.round(inputBudget * minReductionRatio),
  }
}
