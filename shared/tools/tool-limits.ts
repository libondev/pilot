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

export type ToolLimit = keyof typeof toolLimitBounds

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
