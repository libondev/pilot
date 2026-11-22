import { errorPayload } from '../../shared/core/app-error.js'
import { electronApi as api } from '../ipc/electron-api.js'
import { i18n } from './index.js'

/** Translates a coded error from the main process; anything without a code keeps its own message. */
export const errorText = (cause: unknown): string => {
  const payload = errorPayload(cause)

  if (!payload) {
    return cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  }

  const key = `errors.${payload.code}`

  // A code with no catalog entry is a bug in the app, not in the request: showing the code would be a
  // sentence in no language, so the user gets one they can act on and the code goes to the log.
  if (!i18n.global.te(key)) {
    api?.log.error(`no message for error code "${payload.code}"`)

    return i18n.global.t('errors.unknown')
  }

  return i18n.global.t(key, payload.params ?? {})
}
