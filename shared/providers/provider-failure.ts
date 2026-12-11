import { AppError, errorPayload } from '../core/app-error.js'
import { redactSecrets } from '../core/redact.js'

/**
 * What a failed request left behind. The status and the provider's own sentence are the two things the
 * page shows; nothing here guesses at a cause, because providers name causes in too many ways to cover.
 */
export type ProviderFailure = {
  /** The HTTP status, when a response arrived. */
  status?: number
  /** The status's reason phrase, e.g. `Forbidden`, when the provider sent one. */
  statusText?: string
  /** The provider's own sentence, from the response body. */
  detail?: string
  /** The message the SDK reported, which is not always the same sentence. */
  message?: string
  /** The address that failed, kept for the log. */
  url?: string
}

/** The status line the provider answered with, when a response arrived. */
const statusTextOf = (failure: ProviderFailure) =>
  failure.status === undefined
    ? ''
    : [String(failure.status), failure.statusText].filter(Boolean).join(' ')

/**
 * What the provider said, kept as it said it: the status it answered with and the sentence from its
 * body. Causes are too many to translate without guessing, so the raw answer is the honest one.
 */
export const providerFailureText = (failure: string | ProviderFailure): string => {
  const input = typeof failure === 'string' ? { message: failure } : failure
  // Our own failures travel as a coded AppError payload, which the page translates; a provider's
  // sentence is raw text and passes through untouched.
  const coded = [input.message, input.detail].find((value): value is string =>
    Boolean(value && errorPayload(value)),
  )

  if (coded) {
    return coded
  }

  const detail = input.detail?.trim() || input.message?.trim()
  const status = statusTextOf(input)
  const repeatsStatus =
    (status !== '' && (detail?.startsWith(status) ?? false)) ||
    (input.status !== undefined && (detail?.startsWith(String(input.status)) ?? false))

  if (status) {
    return redactSecrets(!repeatsStatus && detail ? `${status}: ${detail}` : detail || status)
  }

  return redactSecrets(detail || new AppError('provider.unknown').message)
}
