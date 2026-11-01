/** Parameters a localized error message can interpolate. */
export type ErrorParams = Record<string, string | number>

export type ErrorPayload = {
  code: string
  params?: ErrorParams
}

/**
 * `detail` is the diagnostic half of an error: what the code alone does not say. It is logged and
 * never shown — the catalog entry for the code is everything the user reads — so it may name a
 * field, a path or a provider's own message. `params` is the other half: values a catalog entry
 * interpolates, which means a key no entry mentions is a value nobody will ever see.
 */
export type AppErrorOptions = ErrorOptions & {
  detail?: string
}

/**
 * An error the renderer can translate. Electron drops everything but `message` when an IPC call
 * rejects, so the code and params travel inside the message itself; `detail` stays behind, in the
 * log of whichever process raised it.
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
