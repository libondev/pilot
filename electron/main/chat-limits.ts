import type { ChatLimitDecision, ChatLimitPause } from '../../shared/chat/chat.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { logError } from './log.js'
import { createPauseRegistry } from './pause-registry.js'
import { writeSettings } from './settings-write.js'

/**
 * An aborted run resolves with `stop` rather than staying parked on a prompt nobody can answer.
 */
const pending = createPauseRegistry<ChatLimitPause, ChatLimitDecision>('limit', () => ({
  resolve: 'stop',
}))

/** Undefined when the session's run is not asking anything. */
export const limitPauseOf = pending.pauseOf

export const askLimitContinue = (input: {
  sessionId: string
  reason: ChatLimitPause['reason']
  used: number
  limit: number
  extensionsLeft: number
  signal: AbortSignal | undefined
  notify: () => void
}): Promise<ChatLimitDecision> =>
  pending.ask({
    sessionId: input.sessionId,
    pause: {
      reason: input.reason,
      used: input.used,
      limit: input.limit,
      extensionsLeft: input.extensionsLeft,
    },
    signal: input.signal,
    notify: input.notify,
  })

/**
 * False when the pause is gone: it was answered already, or its run was stopped. `unlimited` is
 * written here so the next reply starts without a budget, the same way an approval rule is stored.
 */
export const answerLimit = (requestId: string, decision: ChatLimitDecision) => {
  if (pending.answer(requestId, decision) === undefined) {
    return false
  }

  if (decision === 'unlimited') {
    try {
      writeSettings({ [settingsKeys.tools.limitsEnabled]: false })
    } catch (error) {
      // This reply carries on unlimited anyway; only later ones would ask again
      logError('chat', 'failed to turn the tool budget off', error)
    }
  }

  return true
}
