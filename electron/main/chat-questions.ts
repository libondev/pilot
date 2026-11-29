import type { ChatAnswers, ChatQuestion, ChatQuestionnaire } from '../../shared/chat/chat.js'
import { createPauseRegistry } from './pause-registry.js'

/**
 * Nothing is persisted: a question that outlived its process has no answer to give, and the recovery
 * that marks its run interrupted is the right outcome for it.
 */
const pending = createPauseRegistry<ChatQuestionnaire, ChatAnswers>('question', () => ({
  reject: new Error('The user stopped the run before answering.'),
}))

/** Undefined when the session's run does not need the user. */
export const questionnaireOf = pending.pauseOf

/** `notify` fires when the question appears and again when it is gone; the renderer draws from there. */
export const askUser = (
  sessionId: string,
  questions: ChatQuestion[],
  signal: AbortSignal | undefined,
  notify: () => void,
): Promise<ChatAnswers> => pending.ask({ sessionId, pause: { questions }, signal, notify })

/** False when the question is gone: answered already, or its run aborted while the form was up. */
export const answerQuestion = (requestId: string, answers: ChatAnswers) =>
  pending.answer(requestId, answers) !== undefined
