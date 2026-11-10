import type { ChatAnswers, ChatQuestion, ChatQuestionnaire } from '../../shared/chat/chat.js'
import { createPauseRegistry } from './pause-registry.js'

/**
 * The questions a run is blocked on. Nothing is persisted: a question that outlived its process has
 * no answer to give, and the recovery that marks its run interrupted is the right outcome for it.
 */
const pending = createPauseRegistry<ChatQuestionnaire, ChatAnswers>('question', () => ({
  reject: new Error('The user stopped the run before answering.'),
}))

/** The question a session is waiting on, or undefined when its run does not need the user. */
export const questionnaireOf = pending.pauseOf

/**
 * Publishes a questionnaire and resolves with the answers. `notify` is called when the question
 * appears and again when it is gone: the state the renderer draws the form from is pushed from there.
 */
export const askUser = (
  sessionId: string,
  questions: ChatQuestion[],
  signal: AbortSignal | undefined,
  notify: () => void,
): Promise<ChatAnswers> => pending.ask({ sessionId, pause: { questions }, signal, notify })

/**
 * Delivers the user's answers to the tool that is waiting for them. False when the question is gone:
 * it was answered already, or its run was aborted while the form was still on screen.
 */
export const answerQuestion = (requestId: string, answers: ChatAnswers) =>
  pending.answer(requestId, answers) !== undefined
