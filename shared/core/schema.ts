import type { ZodError } from 'zod'
import { z } from 'zod'

/**
 * "path: message; path: message", one line for a log or a tool error. `fallback` names the value when
 * the failure was the value itself rather than one of its fields.
 */
export const issuesText = (error: ZodError, fallback = 'arguments'): string =>
  error.issues
    .map((issue: z.core.$ZodIssue) => `${issue.path.join('.') || fallback}: ${issue.message}`)
    .join('; ')
