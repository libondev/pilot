/**
 * How far one reply may go before it pauses. Both sides need the same numbers: the form shows them
 * and the run engine reads the file directly, never seeing decoded defaults.
 */
export const toolLimitDefaults = {
  maxRounds: 128,
  maxCalls: 256,
  maxExtensions: 3,
} as const

/** What the form will accept, and what a hand-edited file is clamped to. */
export const toolLimitBounds = {
  maxRounds: { min: 1, max: 512 },
  maxCalls: { min: 1, max: 1024 },
  maxExtensions: { min: 0, max: 12 },
} as const

/** How many concurrency-safe calls of one reply may run at once; Claude Code's default. */
export const toolConcurrencyDefault = 10
export const toolConcurrencyBounds = { min: 1, max: 32 } as const

export const clampToolConcurrency = (value: number) =>
  Math.min(
    toolConcurrencyBounds.max,
    Math.max(toolConcurrencyBounds.min, Math.round(value)),
  )

export const readToolConcurrency = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value)
    ? clampToolConcurrency(value)
    : toolConcurrencyDefault

export type ToolLimit = keyof typeof toolLimitBounds

/** The saved per-reply tool budget, as the settings file stores it. */
export type ToolLimits = {
  limitsEnabled: boolean
  maxRounds: number
  maxCalls: number
  maxExtensions: number
}

/** The one clamp the form and the engine share. */
export const clampToolLimit = (value: number, limit: ToolLimit) => {
  const { min, max } = toolLimitBounds[limit]

  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Off only for an explicit false: a settings file that says nothing keeps the budget on. */
export const readToolLimitsEnabled = (value: unknown) => value !== false

/** Reads a stored limit the way the form does, falling back when the file has no usable number. */
export const readToolLimit = (value: unknown, limit: ToolLimit) =>
  typeof value === 'number' && Number.isFinite(value)
    ? clampToolLimit(value, limit)
    : toolLimitDefaults[limit]

/**
 * Sub-agents share the parent's saved budget: an off switch leaves them unbounded, otherwise the
 * saved ceilings apply. `maxExtensions` never applies because a sub-agent cannot pause to ask.
 */
export const subagentLimitsOf = (limits: ToolLimits) => ({
  maxSteps: limits.limitsEnabled ? limits.maxRounds : Number.POSITIVE_INFINITY,
  maxToolCalls: limits.limitsEnabled ? limits.maxCalls : Number.POSITIVE_INFINITY,
})
