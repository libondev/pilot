/** Parameters a localized error message can interpolate. */
export type ErrorParams = Record<string, string | number>

export type ErrorPayload = {
  code: string
  params?: ErrorParams
}

/**
 * An error the renderer can translate. Electron drops everything but `message` when an IPC call
 * rejects, so the code and params travel inside the message itself.
 */
export class AppError extends Error {
  readonly code: string
  readonly params?: ErrorParams

  constructor(code: string, params?: ErrorParams, options?: ErrorOptions) {
    super(JSON.stringify({ code, ...(params ? { params } : {}) }), options)
    this.name = 'AppError'
    this.code = code
    this.params = params
  }
}

const isPayload = (value: unknown): value is ErrorPayload => {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const candidate = value as Partial<ErrorPayload>

  return (
    typeof candidate.code === 'string' &&
    (candidate.params === undefined ||
      (typeof candidate.params === 'object' && candidate.params !== null))
  )
}

/** Reads a coded error out of an Error, an IPC rejection or a stored error string. */
export const errorPayload = (cause: unknown): ErrorPayload | null => {
  if (cause instanceof AppError) {
    return { code: cause.code, ...(cause.params ? { params: cause.params } : {}) }
  }

  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''

  try {
    const parsed: unknown = JSON.parse(message)

    return isPayload(parsed) ? parsed : null
  } catch {
    return null
  }
}
