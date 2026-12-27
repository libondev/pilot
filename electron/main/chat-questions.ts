import type { ChatAnswers, ChatQuestion, ChatQuestionnaire } from '../../shared/chat/chat.js'
import {
  removeStoredPause,
  rewritePauseResult,
  saveStoredPause,
  storedPauseByRequest,
  storedPausesOfSession,
  type StoredPause,
} from '../../shared/chat/pauses.js'
import { isRecord } from '../../shared/core/guards.js'
import { createPauseRegistry } from './pause-registry.js'
import { answersText, askUserName } from './tools/ask-user.js'

/**
 * The question stays on the row while it is unanswered: a process that dies with the form open leaves
 * the answer to be given after the restart, and the reply continues from it.
 */
const pending = createPauseRegistry<ChatQuestionnaire, ChatAnswers>(
  'question',
  () => ({
    reject: new Error('The user stopped the run before answering.'),
  }),
  {
    asked: (entry) => {
      saveStoredPause({
        requestId: entry.requestId,
        sessionId: entry.sessionId,
        kind: 'question',
        ...(entry.callId ? { callId: entry.callId } : {}),
        payload: { questions: entry.pause.questions },
      })
    },
    settled: (requestId) => removeStoredPause(requestId),
  },
)

/** Undefined when the session's run does not need the user. */
export const questionnaireOf = pending.pauseOf

/** `notify` fires when the question appears and again when it is gone; the renderer draws from there. */
export const askUser = (
  sessionId: string,
  questions: ChatQuestion[],
  signal: AbortSignal | undefined,
  notify: () => void,
  callId?: string,
): Promise<ChatAnswers> =>
  pending.ask({ sessionId, pause: { questions }, signal, notify, ...(callId ? { callId } : {}) })

/** False when the question is gone: answered already, or its run aborted while the form was up. */
export const answerQuestion = (requestId: string, answers: ChatAnswers) =>
  pending.answer(requestId, answers) !== undefined

const questionsOf = (payload: unknown): ChatQuestion[] | undefined =>
  isRecord(payload) && Array.isArray(payload.questions)
    ? (payload.questions as ChatQuestion[])
    : undefined

/** Picks the first valid question pause from a pre-read session pause list. */
export const questionnaireFromPauses = (
  pauses: readonly StoredPause[],
): ChatQuestionnaire | undefined => {
  for (const pause of pauses) {
    if (pause.kind !== 'question') {
      continue
    }

    const questions = questionsOf(pause.payload)

    if (questions) {
      return { requestId: pause.requestId, questions, restored: true }
    }
  }

  return undefined
}

/** A question whose run died: read back so the form still shows until it is answered. */
export const restoredQuestionnaireOf = (sessionId: string): ChatQuestionnaire | undefined =>
  questionnaireFromPauses(storedPausesOfSession(sessionId, 'question'))

/** The answer takes the interrupted call's place in the transcript; the caller continues the reply. */
export const answerRestoredQuestion = (
  requestId: string,
  answers: ChatAnswers,
): { sessionId: string } | undefined => {
  const pause = storedPauseByRequest(requestId)

  if (!pause || pause.kind !== 'question') {
    return undefined
  }

  const questions = questionsOf(pause.payload)

  if (!questions) {
    return undefined
  }

  rewritePauseResult({
    pause,
    toolName: askUserName,
    output: answersText(questions, answers),
    isError: false,
  })
  removeStoredPause(requestId)

  return { sessionId: pause.sessionId }
}
