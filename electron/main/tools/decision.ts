import type { ReferenceImage } from '../../../shared/tools/generate-image.js'
import type { ClassifierAnswer, JsonObject, JsonValue } from '@earendil-works/pi-ai'
import { array, literal, number, object, record, string, union, unknown } from 'zod'
import { maxChatImages } from '../../../shared/chat/chat.js'
import { messageOf } from '../../../shared/core/guards.js'
import { decisionName } from '../../../shared/tools/decision.js'
import { readReferenceImages } from '../image-draw.js'
import { defineTool, textResult } from './define.js'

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

const decisionParameters = object({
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

const percent = (value: number) => `${(value * 100).toFixed(1)}%`

const formatAnswer = (id: string, answer: ClassifierAnswer): string => {
  if (answer.type === 'choice') {
    const breakdown = Object.entries(answer.probabilities)
      .sort(([, a], [, b]) => b - a)
      .map(([label, prob]) => `${label}: ${percent(prob)}`)
      .join(', ')

    return `- ${id}: ${answer.choice} (confidence ${percent(answer.confidence)}${breakdown ? `; ${breakdown}` : ''})`
  }

  if (answer.type === 'score') {
    return `- ${id}: score ${answer.score.toFixed(2)} (confidence ${percent(answer.confidence)})`
  }

  return `- ${id}: ${answer.probability >= 0.5 ? 'true' : 'false'} (probability ${percent(answer.probability)})`
}

export const decisionModule = defineTool({
  name: decisionName,
  label: 'Decision',
  group: 'chat',
  defaultMode: 'lazy',
  description: [
    'Ask the configured decision (classifier) model to evaluate structured state against choice, score, or bool questions.',
    'Returns calibrated probabilities and confidence without generating prose. Pass local file paths in `images` to judge images alongside `state`.',
  ].join(' '),
  guideline:
    'When you need fast calibrated classification, scoring, or yes/no routing over structured data, load `decision` and pass explicit criteria.',
  schema: decisionParameters,
  execute: async (params, host, { signal }) => {
    if (!host.decide) {
      return textResult('Decision models are not available in this conversation.', true)
    }

    let images: ReferenceImage[] = []

    if (params.images?.length) {
      try {
        images = await readReferenceImages(params.images, host.resolvePath)
      } catch (error) {
        return textResult(messageOf(error), true)
      }
    }

    const result = await host.decide(
      {
        state: JSON.parse(JSON.stringify(params.state)) as JsonObject,
        questions: params.questions,
        ...(images.length > 0
          ? {
              images: images.map((image) => ({
                type: 'image' as const,
                data: image.data,
                mimeType: image.mimeType,
              })),
            }
          : {}),
      },
      {
        ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
        signal,
      },
    )
    const modelLabel = `${result.model.providerId}/${result.model.modelId}`
    const lines = Object.entries(result.answers).map(([id, answer]) => formatAnswer(id, answer))

    return {
      content: [
        {
          type: 'text',
          text:
            lines.length > 0
              ? `Decision (${modelLabel}):\n${lines.join('\n')}`
              : `Decision (${modelLabel}): no answers returned.`,
        },
      ],
      details: { model: modelLabel, answers: result.answers },
      structuredContent: {
        model: modelLabel,
        answers: JSON.parse(JSON.stringify(result.answers)) as JsonValue,
      },
    }
  },
})
