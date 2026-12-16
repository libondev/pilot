import type { ZodError, ZodType } from 'zod'
import { z } from 'zod'

/**
 * The items a schema accepts, with the ones it rejects dropped: one bad entry costs its own row, not
 * the whole list. For a value where a rejection should reach the user, use `safeParse` and build the
 * sentence from `issuesText`.
 */
export const parseAll = <T>(schema: ZodType<T>, value: unknown): T[] => {
  if (!Array.isArray(value)) {
    return []
  }

  return value.flatMap((item) => {
    const parsed = schema.safeParse(item)

    return parsed.success ? [parsed.data] : []
  })
}

/**
 * "path: message; path: message", one line for a log or a tool error. `fallback` names the value when
 * the failure was the value itself rather than one of its fields.
 */
export const issuesText = (error: ZodError, fallback = 'arguments'): string =>
  error.issues
    .map((issue: z.core.$ZodIssue) => `${issue.path.join('.') || fallback}: ${issue.message}`)
    .join('; ')
