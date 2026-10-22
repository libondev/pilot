/** Narrowing helpers shared by every parser in this directory. */

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)
