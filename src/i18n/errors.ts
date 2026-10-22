import { errorPayload } from '../../shared/core/app-error.js'
import { i18n } from './index.js'

/**
 * Translates a coded error coming from the main process. Anything without a code keeps its original
 * message, which is the right fallback for programming errors and unexpected failures.
 */
export const errorText = (cause: unknown): string => {
  const payload = errorPayload(cause)

  if (!payload) {
    return cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  }

  const key = `errors.${payload.code}`

  return i18n.global.te(key) ? i18n.global.t(key, payload.params ?? {}) : payload.code
}
