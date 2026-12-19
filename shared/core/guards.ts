export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** A string value as it is; anything else is absent. */
export const stringOf = (value: unknown) => (typeof value === 'string' ? value : undefined)

/**
 * An error parameter is a string, so a rejected value is reported as it was written rather than as
 * `[object Object]` — the parsers interpolate it into a message the user reads.
 */
export const describeValue = (value: unknown) =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? 'unknown')

/** The message a thrown or IPC-rejected value carries; anything else carries none. */
export const causeTextOf = (cause: unknown): string => {
  if (cause instanceof Error) {
    return cause.message
  }

  return typeof cause === 'string' ? cause : ''
}

/** Drops `undefined` entries so serialized configs and `Object.keys` checks stay free of empty keys. */
export const omitUndefined = <T extends Record<string, unknown>>(obj: T): T =>
  Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)) as T
