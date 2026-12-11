import type { ChatWaitingKind } from '../../shared/chat/chat.js'
import { randomUUID } from 'node:crypto'
import { logError } from './log.js'

/**
 * A request a run is parked on: a question, a budget extension or a tool approval. One per session,
 * answered by request id and read by session id. Nothing survives the process.
 */

/** The kind of pause each session is holding; the one place exclusivity is enforced. */
const occupied = new Map<string, ChatWaitingKind>()

/** The kind of pause a session is holding, if any. */
export const pauseKindOf = (sessionId: string) => occupied.get(sessionId)

/** What an aborted run settles with. */
type AbortOutcome<A> = { resolve: A } | { reject: Error }

type PauseEntry<P, A, M> = {
  sessionId: string
  pause: P
  /** What acting on the answer needs; never reaches the renderer. */
  meta: M | undefined
  answer: (value: A) => void
}

type PauseRegistry<P extends { requestId: string }, A, M = undefined> = {
  pauseOf: (sessionId: string) => P | undefined
  /** Publishes the request; `notify` runs as it appears and again as it goes. */
  ask: (input: {
    sessionId: string
    pause: Omit<P, 'requestId'>
    meta?: M
    signal: AbortSignal | undefined
    notify: () => void
  }) => Promise<A>
  /** The entry the answer went to, or undefined when the request was already gone. */
  answer: (requestId: string, value: A) => PauseEntry<P, A, M> | undefined
}

export const createPauseRegistry = <P extends { requestId: string }, A, M = undefined>(
  kind: ChatWaitingKind,
  onAbort: () => AbortOutcome<A>,
): PauseRegistry<P, A, M> => {
  const pending = new Map<string, PauseEntry<P, A, M>>()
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

    if (occupied.get(entry.sessionId) === kind) {
      occupied.delete(entry.sessionId)
    }
  }

  const pauseOf = (sessionId: string): P | undefined => {
    const requestId = waiting.get(sessionId)

    return requestId ? pending.get(requestId)?.pause : undefined
  }

  const ask: PauseRegistry<P, A, M>['ask'] = (input) =>
    new Promise<A>((resolve, reject) => {
      const held = occupied.get(input.sessionId)

      // Two pauses at once is a bug; reject instead of replacing the card on screen
      if (held) {
        reject(new Error(`The conversation is already waiting on a ${held} answer.`))

        return
      }

      const requestId = randomUUID()

      occupied.set(input.sessionId, kind)

      const settled = { done: false }

      const notifySafely = () => {
        try {
          input.notify()
        } catch (error) {
          logError('pause', 'failed to broadcast the pause state', error)
        }
      }

      const settle = () => {
        if (settled.done) {
          return
        }

        settled.done = true
        release(requestId)
        input.signal?.removeEventListener('abort', onAbortListener)
        notifySafely()
      }

      const onAbortListener = () => {
        const outcome = onAbort()

        settle()

        if ('reject' in outcome) {
          reject(outcome.reject)
        } else {
          resolve(outcome.resolve)
        }
      }

      pending.set(requestId, {
        sessionId: input.sessionId,
        pause: { ...input.pause, requestId } as P,
        meta: input.meta,
        answer: (value) => {
          settle()
          resolve(value)
        },
      })
      waiting.set(input.sessionId, requestId)

      if (input.signal?.aborted) {
        onAbortListener()

        return
      }

      input.signal?.addEventListener('abort', onAbortListener, { once: true })

      // Publishing is the ask's first step: if it fails the card never appears, so the ask fails
      // with it instead of parking a run on a question nobody can see.
      try {
        input.notify()
      } catch (error) {
        logError('pause', 'failed to broadcast the pause state', error)
        settle()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })

  const answer: PauseRegistry<P, A, M>['answer'] = (requestId, value) => {
    const entry = pending.get(requestId)

    if (!entry) {
      return undefined
    }

    entry.answer(value)

    return entry
  }

  return { pauseOf, ask, answer }
}
