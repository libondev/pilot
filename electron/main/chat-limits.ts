import type { ChatLimitDecision, ChatLimitPause } from '../../shared/chat/chat.js'
import { createPauseRegistry } from './pause-registry.js'

/**
 * The tool budget a run ran out of, held until the user decides. An aborted run resolves with `stop`
 * rather than staying parked on a prompt nobody can answer.
 */
const pending = createPauseRegistry<ChatLimitPause, ChatLimitDecision>('limit', () => ({
  resolve: 'stop',
}))

/** The pause a session is waiting on, or undefined when its run is not asking anything. */
export const limitPauseOf = pending.pauseOf

/** Publishes the pause and resolves with the user's decision. */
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

/** False when the pause is gone: it was answered already, or its run was stopped. */
export const answerLimit = (requestId: string, decision: ChatLimitDecision) =>
  pending.answer(requestId, decision) !== undefined
