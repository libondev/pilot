import { AppError } from '../core/app-error.js'
import { chatSessionIdPattern } from './chat.js'

/** Rejects every id that is not a UUID; a malformed id must never reach the database. */
export const assertSessionId = (id: string) => {
  if (!chatSessionIdPattern.test(id)) {
    throw new AppError('chat.sessionIdInvalid')
  }

  return id
}
