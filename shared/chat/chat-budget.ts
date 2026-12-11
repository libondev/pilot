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
/**
 * The share of the window a nonsensical output ceiling is replaced with. Some catalog entries publish
 * `output` equal to the whole window (deepseek-v3.2, grok-4.5); reserving all of it leaves no input
 * budget, and a zero input budget switches compaction off for that model. A ceiling that actually
 * fits is left alone: MiniMax-M2's 131k of 204k is a real pair, and cutting its reservation would
 * overstate the room its prompt has.
 */
const maxReserveRatio = 0.5
const summaryRatio = 0.05
/** A chain may hold several segments; past this share of the window it is folded back into one. */
const summaryChainRatio = 0.15
const triggerRatio = 0.8
const targetRatio = 0.6
const minReductionRatio = 0.1

export const contextBudgetOf = (contextWindow: number, maxTokens: number): ContextBudget => {
  const reserve = Math.max(minReserve, Math.round(contextWindow * reserveRatio))
  // Only a ceiling that would swallow the whole window is replaced; `maxTokens` itself still reports
  // the endpoint's real limit, so the figure a request may emit never changes here.
  const reservation =
    maxTokens >= contextWindow - reserve ? Math.round(contextWindow * maxReserveRatio) : maxTokens
  const inputBudget = Math.max(0, contextWindow - reservation - reserve)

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
