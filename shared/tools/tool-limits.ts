/**
 * How far one reply may go before it pauses for the user, and what an unset key means. Both sides
 * need the same numbers: the settings form shows them, and the run engine reads the file directly
 * without ever seeing the form's decoded defaults.
 */
export const toolLimitDefaults = {
  maxRounds: 64,
  maxCalls: 128,
  maxExtensions: 3,
} as const

/** What the form will accept, and what a hand-edited file is clamped to. */
export const toolLimitBounds = {
  maxRounds: { min: 1, max: 200 },
  maxCalls: { min: 1, max: 1000 },
  maxExtensions: { min: 0, max: 10 },
} as const

export type ToolLimit = keyof typeof toolLimitBounds

/** The one clamp the form and the engine share: round first, then hold the value inside its bounds. */
export const clampToolLimit = (value: number, limit: ToolLimit) => {
  const { min, max } = toolLimitBounds[limit]

  return Math.min(max, Math.max(min, Math.round(value)))
}

/** Reads a stored limit the way the form does, falling back when the file has no usable number. */
export const readToolLimit = (value: unknown, limit: ToolLimit) =>
  typeof value === 'number' && Number.isFinite(value)
    ? clampToolLimit(value, limit)
    : toolLimitDefaults[limit]
