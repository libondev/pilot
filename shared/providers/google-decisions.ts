import type {
  ClassifierAnswer,
  ClassifierApi,
  ClassifierContext,
  ClassifierModel,
  ClassifierOptions,
  ClassifierQuestion,
  ClassifierResult,
  ProviderClassifier,
  Usage,
} from '@earendil-works/pi-ai'
import { calculateCost } from '@earendil-works/pi-ai'
import { isRecord, messageOf } from '../core/guards.js'
import { countOf, errorMessageOf, hasHeader } from './http-image-api.js'

const label = 'Google Decisions'

const errorResult = (
  model: ClassifierModel<ClassifierApi>,
  errorMessage: string,
  stopReason: 'error' | 'aborted' = 'error',
): ClassifierResult => ({
  api: model.api,
  provider: model.provider,
  model: model.id,
  answers: {},
  stopReason,
  errorMessage,
  timestamp: Date.now(),
})

const wireQuestion = (question: ClassifierQuestion) => {
  if (question.type === 'choice') {
    return {
      type: 'choice',
      instructions: question.instructions,
      criteria: question.criteria,
    }
  }

  if (question.type === 'score') {
    return {
      type: 'score',
      instructions: question.instructions,
      criteria: question.criteria,
    }
  }

  return {
    type: 'noul',
    instructions: question.instructions,
    criteria: {
      true_description: question.criteria.true,
      false_description: question.criteria.false,
    },
  }
}

const wireInput = (context: ClassifierContext) => {
  const stateText = JSON.stringify(context.state)
  const images = context.images ?? []

  if (images.length === 0) {
    return stateText
  }

  return [
    { type: 'text', text: stateText },
    ...images.map((image) => ({
      type: 'image',
      data: image.data,
      mime_type: image.mimeType,
    })),
  ]
}

const pickRecord = (
  obj: Record<string, unknown>,
  snakeKey: string,
  camelKey: string,
): Record<string, unknown> | undefined => {
  const snake = obj[snakeKey]

  if (isRecord(snake)) {
    return snake
  }

  const camel = obj[camelKey]

  return isRecord(camel) ? camel : undefined
}

const pickNonEmptyString = (
  obj: Record<string, unknown>,
  snakeKey: string,
  camelKey: string,
): string | undefined => {
  const snake = obj[snakeKey]

  if (typeof snake === 'string' && snake) {
    return snake
  }

  const camel = obj[camelKey]

  return typeof camel === 'string' && camel ? camel : undefined
}

export const googleBlockMessageOf = (body: unknown): string | undefined => {
  if (!isRecord(body)) {
    return undefined
  }

  const feedback = pickRecord(body, 'prompt_feedback', 'promptFeedback')

  if (!feedback) {
    return undefined
  }

  const reason = pickNonEmptyString(feedback, 'block_reason', 'blockReason')

  if (!reason) {
    return undefined
  }

  return (
    pickNonEmptyString(feedback, 'block_reason_message', 'blockReasonMessage') ??
    `Request blocked: ${reason}`
  )
}

const finiteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

const parseAnswer = (id: string, question: ClassifierQuestion, raw: unknown): ClassifierAnswer => {
  if (!isRecord(raw)) {
    throw new Error(`${label} returned an invalid answer for ${id}.`)
  }

  if (question.type === 'choice') {
    if (
      raw.type !== 'choice' ||
      typeof raw.choice !== 'string' ||
      !isRecord(raw.probabilities) ||
      !finiteNumber(raw.confidence)
    ) {
      throw new Error(`${label} did not return a valid choice answer for ${id}.`)
    }

    const probabilities: Record<string, number> = {}

    for (const [key, value] of Object.entries(raw.probabilities)) {
      if (!finiteNumber(value)) {
        throw new Error(`${label} returned invalid probability for ${id}.${key}.`)
      }

      probabilities[key] = value
    }

    return {
      type: 'choice',
      choice: raw.choice,
      probabilities,
      confidence: raw.confidence,
    }
  }

  if (question.type === 'score') {
    if (raw.type !== 'score' || !finiteNumber(raw.score) || !finiteNumber(raw.confidence)) {
      throw new Error(`${label} did not return a valid score answer for ${id}.`)
    }

    return {
      type: 'score',
      score: raw.score,
      confidence: raw.confidence,
    }
  }

  if (raw.type !== 'noul' || !finiteNumber(raw.noul)) {
    throw new Error(`${label} did not return a valid noul answer for ${id}.`)
  }

  return {
    type: 'bool',
    probability: raw.noul,
  }
}

const usageOf = (raw: Record<string, unknown>, model: ClassifierModel<ClassifierApi>) => {
  const input = countOf(raw.total_input_tokens) ?? 0
  const cacheRead = countOf(raw.total_cached_tokens) ?? 0
  const output = (countOf(raw.total_output_tokens) ?? 0) + (countOf(raw.total_thought_tokens) ?? 0)
  const totalTokens = countOf(raw.total_tokens) ?? input + output

  if (input === 0 && cacheRead === 0 && output === 0 && totalTokens === 0) {
    return undefined
  }

  const usage: Usage = {
    input,
    output,
    cacheRead,
    cacheWrite: 0,
    totalTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }

  calculateCost(model, usage)

  return usage
}

const isAbortError = (error: unknown, signal?: AbortSignal) =>
  signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')

const classify = async (
  model: ClassifierModel<ClassifierApi>,
  context: ClassifierContext,
  options?: ClassifierOptions,
): Promise<ClassifierResult> => {
  const modelName = model.id.replace(/^models\//, '')
  const url = `${model.baseUrl.replace(/\/+$/, '')}/decisions`
  const headers: Record<string, string> = {
    ...model.headers,
    ...options?.headers,
    'content-type': 'application/json',
  }

  if (options?.apiKey && !hasHeader(headers, 'x-goog-api-key')) {
    headers['x-goog-api-key'] = options.apiKey
  }

  const questions = Object.fromEntries(
    Object.entries(context.questions).map(([id, question]) => [id, wireQuestion(question)]),
  )

  let payload: unknown = {
    model: modelName,
    input: wireInput(context),
    questions,
  }

  if (options?.onPayload) {
    payload = (await options.onPayload(payload, model)) ?? payload
  }

  const fetchImpl = options?.fetch ?? globalThis.fetch

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: options?.signal,
    })

    const rawText = await response.text()
    let body: unknown

    try {
      body = rawText ? JSON.parse(rawText) : undefined
    } catch {
      body = undefined
    }

    if (!response.ok) {
      return errorResult(model, errorMessageOf(body, response.status))
    }

    const blocked = googleBlockMessageOf(body)

    if (blocked) {
      return errorResult(model, blocked)
    }

    if (!isRecord(body) || !isRecord(body.answers)) {
      return errorResult(model, `${label} returned an unexpected response.`)
    }

    const answers: Record<string, ClassifierAnswer> = {}

    for (const [id, question] of Object.entries(context.questions)) {
      answers[id] = parseAnswer(id, question, body.answers[id])
    }

    const usage = isRecord(body.usage) ? usageOf(body.usage, model) : undefined

    return {
      api: model.api,
      provider: model.provider,
      model: model.id,
      answers,
      ...(usage ? { usage } : {}),
      stopReason: 'stop',
      timestamp: Date.now(),
    }
  } catch (error) {
    if (isAbortError(error, options?.signal)) {
      return errorResult(model, 'Request aborted', 'aborted')
    }

    return errorResult(model, messageOf(error))
  }
}

/**
 * Gemini's native Decisions API — `POST {baseUrl}/decisions` authenticated via `x-goog-api-key`,
 * mapping `bool` questions to Gemini's `noul` question/answer format.
 */
export const googleDecisionsApi = (): ProviderClassifier => ({ classify })
