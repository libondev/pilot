import { isRecord } from '../core/guards.js'

/**
 * The one place these numbers live: the main process compacts with them and the renderer decides
 * where the gauge warns and when "condense" would do anything. A second copy drifts as soon as one
 * side is tuned.
 *
 * Compaction starts near 85-90% of the window, the band Claude Code, Codex, OpenCode and Cline
 * compact in. Two things keep it there: the share kept free for the reply's output is capped,
 * because reserving the whole declared ceiling (deepseek-v4.1-flash declares 384k of 1M) put the
 * trigger at half the window; and the line never passes 90% full, however small that ceiling is.
 */
export type CompactionConfig = {
  enabled?: boolean
}

type ResolvedCompactionPolicy = {
  enabled: boolean
}

export type ContextBudget = {
  contextWindow: number
  maxTokens: number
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
  /** False switches automatic blocking compaction off; manual compact still works. */
  autoEnabled?: boolean
}

/** Room kept below the window so a reply never eats into its own answer, whatever the window. */
const minReserve = 1024
const reserveRatio = 0.03
/** The most of the window kept free for the reply's output; a larger declared ceiling is not reserved. */
const replyReserveRatio = 0.12
/** Past this share of the window a run compacts, however small the reply's ceiling is. */
const triggerCeilingRatio = 0.9
const targetRatio = 0.6
const minReductionRatio = 0.1
const summaryRatio = 0.05
/** A chain may hold several segments; past this share of the trigger it is folded back into one. */
const summaryChainRatio = 0.15

const configKeys = new Set(['enabled'])

/** Validates untrusted compaction config input strictly; null/undefined/empty normalize to null. */
export const validateCompactionConfig = (raw: unknown): CompactionConfig | null => {
  if (raw === null || raw === undefined) {
    return null
  }

  if (!isRecord(raw)) {
    throw new RangeError('compaction must be an object')
  }

  for (const key of Object.keys(raw)) {
    if (!configKeys.has(key)) {
      throw new RangeError(`compaction.${key} is not a valid compaction field`)
    }
  }

  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    throw new RangeError('compaction.enabled must be a boolean')
  }

  return parseCompactionConfig(raw) ?? null
}

export const parseCompactionConfig = (raw: unknown): CompactionConfig | undefined => {
  if (!isRecord(raw)) {
    return undefined
  }

  const out: CompactionConfig = {}

  if (typeof raw.enabled === 'boolean') {
    out.enabled = raw.enabled
  }

  return Object.keys(out).length > 0 ? out : undefined
}

export const resolveCompactionPolicy = (settings?: CompactionConfig): ResolvedCompactionPolicy => {
  return { enabled: settings?.enabled !== false }
}

export const contextBudgetOf = (contextWindow: number, maxTokens: number): ContextBudget => {
  const reserve = Math.max(minReserve, Math.round(contextWindow * reserveRatio))
  const replyShare = Math.round(contextWindow * replyReserveRatio)
  // No declared ceiling keeps the shared reply reserve rather than leaving the prompt unbounded
  const replyReserve = Math.min(maxTokens > 0 ? maxTokens : replyShare, replyShare)
  const trigger = Math.max(
    0,
    Math.min(
      contextWindow - reserve - replyReserve,
      Math.round(contextWindow * triggerCeilingRatio),
    ),
  )

  return {
    contextWindow,
    maxTokens,
    trigger,
    target: Math.round(trigger * targetRatio),
    minReduction: Math.round(trigger * minReductionRatio),
    summaryBudget: Math.max(minReserve, Math.round(trigger * summaryRatio)),
    summaryLimit: Math.max(minReserve * 3, Math.round(trigger * summaryChainRatio)),
  }
}

export const resolveContextBudget = (input: {
  contextWindow: number
  maxTokens: number
  settings?: CompactionConfig
}): ContextBudget => {
  const base = contextBudgetOf(input.contextWindow, input.maxTokens)
  const policy = resolveCompactionPolicy(input.settings)

  return {
    ...base,
    autoEnabled: policy.enabled,
  }
}
