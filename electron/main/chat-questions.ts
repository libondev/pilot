import type { ChatAnswers, ChatQuestion, ChatQuestionnaire } from '../../shared/chat/chat.js'
import { randomUUID } from 'node:crypto'

/**
 * The questions a run is blocked on. A chat has at most one run in flight, so a session has at most
 * one question waiting; the registry is keyed twice because the renderer answers by request id while
 * the state is read by session id.
 *
 * Nothing here is persisted: a question that outlived its process has no answer to give, and the
 * recovery that marks its run interrupted is the right outcome for it.
 */

type Pending = {
  sessionId: string
  questionnaire: ChatQuestionnaire
  answer: (answers: ChatAnswers) => void
}

const pending = new Map<string, Pending>()
const waiting = new Map<string, string>()

const release = (requestId: string) => {
  const entry = pending.get(requestId)

  if (entry) {
    pending.delete(requestId)

    // A newer question in the same session may have taken the slot over already
    if (waiting.get(entry.sessionId) === requestId) {
      waiting.delete(entry.sessionId)
    }
  }

  return entry
}

/** The question a session is waiting on, or undefined when its run does not need the user. */
export const questionnaireOf = (sessionId: string): ChatQuestionnaire | undefined => {
  const requestId = waiting.get(sessionId)

  return requestId ? pending.get(requestId)?.questionnaire : undefined
}

/**
 * Publishes a questionnaire and resolves with the answers once the renderer submits them. The
 * promise rejects when the run is aborted, so a stopped run never leaves its tool waiting.
 *
 * `notify` is called when the question appears and again when it is gone: the state the renderer
 * renders the form from is pushed from there.
 */
export const askUser = (
  sessionId: string,
  questions: ChatQuestion[],
  signal: AbortSignal | undefined,
  notify: () => void,
): Promise<ChatAnswers> =>
  new Promise<ChatAnswers>((resolve, reject) => {
    const requestId = randomUUID()

    const settle = () => {
      release(requestId)
      signal?.removeEventListener('abort', onAbort)
      notify()
    }

    const onAbort = () => {
      settle()
      reject(new Error('The user stopped the run before answering.'))
    }

    pending.set(requestId, {
      sessionId,
      questionnaire: { requestId, questions },
      answer: (answers) => {
        settle()
        resolve(answers)
      },
    })
    waiting.set(sessionId, requestId)

    if (signal?.aborted) {
      onAbort()

      return
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    notify()
  })

/**
 * Delivers the user's answers to the tool that is waiting for them. False when the question is gone:
 * it was answered already, or its run was aborted while the form was still on screen.
 */
export const answerQuestion = (requestId: string, answers: ChatAnswers) => {
  const entry = pending.get(requestId)

  if (!entry) {
    return false
  }

  entry.answer(answers)

  return true
}
