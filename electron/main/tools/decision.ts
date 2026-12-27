import type { ReferenceImage } from '../../../shared/tools/generate-image.js'
import type { ClassifierAnswer, JsonObject, JsonValue } from '@earendil-works/pi-ai'
import { messageOf } from '../../../shared/core/guards.js'
import { decisionParameters } from '../../../shared/tools/decision-params.js'
import { decisionName } from '../../../shared/tools/decision.js'
import { readReferenceImages } from '../image-draw.js'
import { defineTool, textResult } from './define.js'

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
