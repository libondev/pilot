import { array, literal, number, object, record, string, union, unknown } from 'zod'
import { maxChatImages } from '../chat/chat.js'

const choiceQuestion = object({
  type: literal('choice'),
  instructions: string().min(1).describe('Question to answer from the state.'),
  criteria: record(string().min(1), string().min(1))
    .refine(
      (value) => Object.keys(value).length >= 2,
      'Choice questions require at least two options.',
    )
    .describe('Map of each option label to what it means.'),
})

const scoreQuestion = object({
  type: literal('score'),
  instructions: string().min(1).describe('Dimension to score from the state.'),
  criteria: array(string().min(1)).min(2).describe('Ordered levels from lowest to highest.'),
})

const boolQuestion = object({
  type: literal('bool'),
  instructions: string().min(1).describe('Yes/no question to answer from the state.'),
  criteria: object({
    true: string().min(1).describe('What a true answer means.'),
    false: string().min(1).describe('What a false answer means.'),
  }).describe('Meanings of true and false.'),
})

const questionSchema = union([choiceQuestion, scoreQuestion, boolQuestion])

export const decisionParameters = object({
  state: record(string(), unknown()).describe('Structured facts or data to judge.'),
  questions: record(string().min(1), questionSchema)
    .refine((value) => Object.keys(value).length > 0, 'At least one question is required.')
    .describe('Map of question IDs to choice, score, or bool questions.'),
  images: array(string().trim().min(1))
    .max(maxChatImages)
    .optional()
    .describe(
      'Optional local image file paths (workspace-relative or absolute) to judge alongside the state.',
    ),
  temperature: number()
    .positive()
    .optional()
    .describe(
      'Optional positive softmax temperature override; APIs that cannot apply it ignore it.',
    ),
})
