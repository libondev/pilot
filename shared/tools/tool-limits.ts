/**
 * How far one reply may go before it pauses for the user, and what an unset key means. Both sides
 * need the same numbers: the settings form shows them, and the run engine reads the file directly
 * without ever seeing the form's decoded defaults.
 */
export const toolLimitDefaults = {
  maxRounds: 32,
  maxCalls: 64,
  maxExtensions: 3,
} as const

/** What the form will accept, and what a hand-edited file is clamped to. */
export const toolLimitBounds = {
  maxRounds: { min: 1, max: 200 },
  maxCalls: { min: 1, max: 1000 },
  maxExtensions: { min: 0, max: 10 },
} as const
