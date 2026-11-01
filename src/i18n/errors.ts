import { errorPayload } from '../../shared/core/app-error.js'
import { electronApi as api } from '../ipc/electron-api.js'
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

  // A code with no catalog entry is a bug in the app, not in the request: showing the code would be
  // a sentence in no language at all, so the user gets one they can act on and the code goes to the
  // log where it can be found again.
  if (!i18n.global.te(key)) {
    api?.log.error(`no message for error code "${payload.code}"`)

    return i18n.global.t('errors.unknown')
  }

  return i18n.global.t(key, payload.params ?? {})
}
