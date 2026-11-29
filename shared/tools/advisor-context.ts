/**
 * How many turns the advisor reads; one turn is a user message plus the assistant's reply. Shared by
 * the settings form and the run engine.
 */

export const advisorTurnsDefault = 6

/** 0 sends the whole conversation. */
export const advisorTurnsBounds = { min: 0, max: 50 } as const

export const clampAdvisorTurns = (value: number) =>
  Math.min(advisorTurnsBounds.max, Math.max(advisorTurnsBounds.min, Math.round(value)))

/** Reads a stored value the way the form does, falling back when the file has no usable number. */
export const readAdvisorTurns = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value)
    ? clampAdvisorTurns(value)
    : advisorTurnsDefault
