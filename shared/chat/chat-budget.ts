/**
 * The one place these numbers live: the main process compacts with them and the renderer decides
 * whether "condense" would do anything. A second copy drifts as soon as one side is tuned.
 */
export type ContextBudget = {
  contextWindow: number
  maxTokens: number
  /** Tokens a request's prompt may occupy before compaction is worth it. */
  inputBudget: number
  /** Tokens the summary itself may take, paid out of the same window. */
  summaryBudget: number
  /** What the whole summary chain may reach; the next compaction folds it into one past this. */
  summaryLimit: number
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
/** A chain may hold several segments; past this share of the window it is folded back into one. */
const summaryChainRatio = 0.15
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
    summaryLimit: Math.max(minReserve * 3, Math.round(inputBudget * summaryChainRatio)),
    trigger: Math.round(inputBudget * triggerRatio),
    target: Math.round(inputBudget * targetRatio),
    minReduction: Math.round(inputBudget * minReductionRatio),
  }
}
