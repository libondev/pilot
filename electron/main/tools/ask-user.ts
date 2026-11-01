import type { ChatAnswers, ChatQuestion } from '../../../shared/chat/chat.js'
import * as z from 'zod'
import { defineTool } from './define.js'

/**
 * The question tool. It mirrors pxd's `QuestionnaireQuestion`, because the renderer hands the
 * parsed arguments straight to the component, and it blocks the run until `host.ask` resolves.
 */

const questionSchema = z.object({
  header: z.string().min(1).describe('Unique key this question and its answer are identified by.'),
  question: z.string().min(1).describe('The question itself, shown above the options.'),
  multiSelect: z.boolean().optional().describe('Let the user pick several options instead of one.'),
  allowFreeformInput: z
    .boolean()
    .optional()
    .describe(
      'Omit this unless the listed options genuinely cannot cover the answer; a free-text field makes the user type instead of choose.',
    ),
  options: z
    .array(
      z.object({
        label: z.string().describe('Text of the choice.'),
        description: z.string().optional().describe('One line explaining what the choice means.'),
      }),
    )
    .optional()
    .describe('Choices to pick from; leave empty when only free text makes sense.'),
})

const askUserSchema = z.object({
  questions: z
    .array(questionSchema)
    .min(1)
    .describe('Questions to ask; they are shown one after another in one form.'),
})

/** The component wants every field, so the arguments' optional ones get their defaults here. */
const toQuestions = (params: z.infer<typeof askUserSchema>): ChatQuestion[] =>
  params.questions.map((question) => ({
    header: question.header,
    question: question.question,
    multiSelect: question.multiSelect ?? false,
    // Without choices, free text is the only way to answer, so it is not optional then
    allowFreeformInput: question.options?.length ? question.allowFreeformInput === true : true,
    options: (question.options ?? []).map((option) => ({
      label: option.label,
      description: option.description ?? '',
    })),
  }))

/** What the model reads back: one line per question, keyed by the header it chose. */
const answersText = (questions: ChatQuestion[], answers: ChatAnswers) =>
  questions
    .map((question) => {
      const answer = answers[question.header]
      const picked = answer
        ? [...answer.selected, answer.freeText?.trim() ?? ''].filter(Boolean)
        : []

      return `- ${question.header} (${question.question}): ${picked.length ? picked.join('; ') : 'skipped'}`
    })
    .join('\n')

/** Named here because the run cannot execute it alongside another call: it blocks on the user. */
export const askUserName = 'ask_user'

export const askUserModule = defineTool({
  name: askUserName,
  label: 'Ask the user',
  description: [
    'Ask the user one or more questions and wait for the answers.',
    'Use it when a decision, a preference or a detail only the user can give changes what you do next,',
    'and ask everything you need in one call rather than several.',
    'Offer concrete options whenever you can; the free-text field is for answers the options cannot cover, not an addition to every question.',
    'The run pauses until the user submits or skips.',
  ].join(' '),
  group: 'chat',
  guideline: 'When the user has to choose, ask with ask_user instead of assuming an answer.',
  schema: askUserSchema,
  execute: async (params, host) => {
    const questions = toQuestions(params)
    const answers = await host.ask(questions)

    return {
      content: [{ type: 'text', text: answersText(questions, answers) }],
      details: { answers },
    }
  },
})
