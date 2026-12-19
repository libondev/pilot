import { causeTextOf } from './guards.js'

/** Parameters a localized error message can interpolate. */
type ErrorParams = Record<string, string | number>

type ErrorPayload = {
  code: string
  params?: ErrorParams
}

/**
 * `detail` is the diagnostic half: logged and never shown. `params` is what a catalog entry
 * interpolates.
 */
type AppErrorOptions = ErrorOptions & {
  detail?: string
}

/**
 * An error the renderer can translate. Electron keeps only `message` when an IPC call rejects, so the
 * code and params travel inside it; `detail` stays in the log of the process that raised it.
 */
export class AppError extends Error {
  readonly code: string
  readonly params?: ErrorParams
  readonly detail?: string

  constructor(code: string, params?: ErrorParams, options?: AppErrorOptions) {
    super(JSON.stringify({ code, ...(params ? { params } : {}) }), { cause: options?.cause })
    this.name = 'AppError'
    this.code = code
    this.params = params
    this.detail = options?.detail
  }
}

const isPayload = (value: unknown): value is ErrorPayload => {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Record<string, unknown>

  // A provider's own error body can carry a `code` too, so only AppError's exact shape counts
  return (
    Object.keys(candidate).every((key) => key === 'code' || key === 'params') &&
    typeof candidate.code === 'string' &&
    (candidate.params === undefined ||
      (typeof candidate.params === 'object' && candidate.params !== null))
  )
}

/**
 * A rejection from the main process arrives wrapped in its channel — "Error invoking remote method
 * 'x': AppError: {...}" — so the payload is also looked for after that prefix.
 */
const payloadOf = (message: string): ErrorPayload | null => {
  const start = message.indexOf('{')

  for (const text of start > 0 ? [message, message.slice(start)] : [message]) {
    try {
      const parsed: unknown = JSON.parse(text)

      if (isPayload(parsed)) {
        return parsed
      }
    } catch {
      // Not this shape; the other one still gets its turn
    }
  }

  return null
}

/** Reads a coded error out of an Error, an IPC rejection or a stored error string. */
export const errorPayload = (cause: unknown): ErrorPayload | null => {
  if (cause instanceof AppError) {
    return { code: cause.code, ...(cause.params ? { params: cause.params } : {}) }
  }

  return payloadOf(causeTextOf(cause))
}
