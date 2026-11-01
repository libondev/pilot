import { randomUUID } from 'node:crypto'

/**
 * A request a run is parked on until the user answers: a questionnaire, a budget extension or a tool
 * approval. A session has at most one run in flight, so it has at most one pending request; the
 * registry is keyed twice because the renderer answers by request id while the state the sidebar
 * draws is read by session id.
 *
 * Nothing here survives the process: a request that outlived its run has no answer to give, and the
 * recovery that marks that run interrupted is the right outcome for it.
 */

/** What an aborted run settles with: it must not be left waiting on a card nobody can answer. */
export type AbortOutcome<A> = { resolve: A } | { reject: Error }

export type PauseEntry<P, A, M> = {
  sessionId: string
  pause: P
  /** Whatever acting on the answer needs, kept out of `pause` so it never reaches the renderer. */
  meta: M | undefined
  answer: (value: A) => void
}

export type PauseRegistry<P extends { requestId: string }, A, M = undefined> = {
  /** The request a session is waiting on, or undefined when its run needs nothing from the user. */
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

    // A newer request in the same session may have taken the slot over already
    if (waiting.get(entry.sessionId) === requestId) {
      waiting.delete(entry.sessionId)
    }
  }

  const pauseOf = (sessionId: string): P | undefined => {
    const requestId = waiting.get(sessionId)

    return requestId ? pending.get(requestId)?.pause : undefined
  }

  const ask: PauseRegistry<P, A, M>['ask'] = (input) =>
    new Promise<A>((resolve, reject) => {
      const requestId = randomUUID()

      const settle = () => {
        release(requestId)
        input.signal?.removeEventListener('abort', onAbortListener)
        input.notify()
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
      input.notify()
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
