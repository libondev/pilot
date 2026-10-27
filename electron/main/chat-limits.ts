import type { ChatLimitDecision, ChatLimitPause } from '../../shared/chat/chat.js'
import { randomUUID } from 'node:crypto'

/**
 * The tool budget a run ran out of, held until the user decides. Same shape as the question registry:
 * a session has at most one run in flight, so one pending decision per session, keyed by request id
 * for the window and by session id for the state.
 *
 * Nothing here survives the process: an unanswered pause belongs to a run recovery marks interrupted.
 */

type Pending = {
  sessionId: string
  pause: ChatLimitPause
  answer: (decision: ChatLimitDecision) => void
}

const pending = new Map<string, Pending>()
const waiting = new Map<string, string>()

const release = (requestId: string) => {
  const entry = pending.get(requestId)

  if (!entry) {
    return
  }

  pending.delete(requestId)

  if (waiting.get(entry.sessionId) === requestId) {
    waiting.delete(entry.sessionId)
  }
}

/** The pause a session is waiting on, or undefined when its run is not asking anything. */
export const limitPauseOf = (sessionId: string): ChatLimitPause | undefined => {
  const requestId = waiting.get(sessionId)

  return requestId ? pending.get(requestId)?.pause : undefined
}

/**
 * Publishes the pause and resolves with the user's decision. An aborted run resolves with `stop`:
 * a stopped run must not be left waiting on a prompt nobody can answer any more.
 */
export const askLimitContinue = (input: {
  sessionId: string
  reason: ChatLimitPause['reason']
  used: number
  limit: number
  extensionsLeft: number
  signal: AbortSignal | undefined
  notify: () => void
}): Promise<ChatLimitDecision> =>
  new Promise<ChatLimitDecision>((resolve) => {
    const requestId = randomUUID()
    const settle = () => {
      release(requestId)
      input.signal?.removeEventListener('abort', onAbort)
      input.notify()
    }
    const onAbort = () => {
      settle()
      resolve('stop')
    }

    pending.set(requestId, {
      sessionId: input.sessionId,
      pause: {
        requestId,
        reason: input.reason,
        used: input.used,
        limit: input.limit,
        extensionsLeft: input.extensionsLeft,
      },
      answer: (decision) => {
        settle()
        resolve(decision)
      },
    })
    waiting.set(input.sessionId, requestId)

    if (input.signal?.aborted) {
      onAbort()

      return
    }

    input.signal?.addEventListener('abort', onAbort, { once: true })
    input.notify()
  })

/** False when the pause is gone: it was answered already, or its run was stopped. */
export const answerLimit = (requestId: string, decision: ChatLimitDecision) => {
  const entry = pending.get(requestId)

  if (!entry) {
    return false
  }

  entry.answer(decision)

  return true
}
