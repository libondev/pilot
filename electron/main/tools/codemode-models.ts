import type { ChatUsageRequest } from '../../../shared/chat/chat.js'
import type {
  AnyModel,
  ClassifierContext,
  ImagesContext,
  Models,
  ModelType,
  ModelTypeMap,
  Usage,
} from '@earendil-works/pi-ai'
import type { CodemodeTool } from '@earendil-works/pi-codemode'
import { promptTokensOf } from '../../../shared/chat/chat.js'
import { isRecord } from '../../../shared/core/guards.js'
import { createLimiter } from '../chat-tools.js'
import { providerFetch } from '../provider-fetch.js'

export const MAX_CONCURRENT_MODEL_CALLS = 4

const modelTypes: ReadonlySet<string> = new Set<ModelType>(['chat', 'image', 'classifier'])

const describeValue = (value: unknown): string => {
  if (value === undefined || value === null) {
    return String(value)
  }

  if (Array.isArray(value)) {
    return value.length === 0 ? 'an empty array' : 'an array'
  }

  if (typeof value === 'object') {
    const keys = Object.keys(value)

    if (keys.length === 0) {
      return '{}'
    }

    return `{ ${keys.slice(0, 6).join(', ')}${keys.length > 6 ? ', ...' : ''} }`
  }

  return typeof value === 'string' ? 'a string' : `a ${typeof value}`
}

const withArticle = (word: string) => `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`

const toModelType = (value: unknown): ModelType => {
  if (typeof value === 'string' && modelTypes.has(value)) {
    return value as ModelType
  }

  throw new Error(
    `Unknown model type ${JSON.stringify(value)}. Use "chat", "image", or "classifier".`,
  )
}

const toProvider = (value: unknown): string | undefined => {
  if (value === undefined || value === null) {
    return undefined
  }

  if (typeof value !== 'string') {
    throw new Error('provider must be a string')
  }

  return value
}

/** Strips configured headers before returning catalog entries to script code. */
const toModelInfo = (model: AnyModel): unknown => {
  const info: Record<string, unknown> = { ...model }
  delete info.headers

  return JSON.parse(JSON.stringify(info))
}

const isStrings = (values: unknown[]): values is string[] =>
  values.length > 0 && values.every((value) => typeof value === 'string')

const classifierShape =
  '{ state: { ... }, images?: [{ type: "image", data: <base64>, mimeType }], questions: { <id>: { type: "choice", instructions, criteria: { <label>: <meaning> } } | { type: "score", instructions, criteria: [<lowest>, ..., <highest>] } | { type: "bool", instructions, criteria: { true: <meaning>, false: <meaning> } } } }'

const checkClassifierContext = (context: unknown): ClassifierContext => {
  const fail = (problem: string) =>
    new Error(`models.classify() ${problem}. Expected context: ${classifierShape}.`)

  if (!isRecord(context)) {
    throw fail(`expects a context object as its second argument, got ${describeValue(context)}`)
  }

  if (!isRecord(context.state)) {
    throw fail(`context.state must be an object, got ${describeValue(context.state)}`)
  }

  const { images } = context

  if (images !== undefined) {
    if (!Array.isArray(images)) {
      throw fail(`context.images must be an array, got ${describeValue(images)}`)
    }

    images.forEach((image: unknown, index) => {
      if (
        !isRecord(image) ||
        image.type !== 'image' ||
        typeof image.data !== 'string' ||
        typeof image.mimeType !== 'string'
      ) {
        throw fail(`context.images[${index}] must be an image block, got ${describeValue(image)}`)
      }
    })
  }

  const { questions } = context

  if (!isRecord(questions) || Object.keys(questions).length === 0) {
    throw fail(
      `context.questions must map question IDs to questions, got ${describeValue(questions)}`,
    )
  }

  for (const [id, question] of Object.entries(questions)) {
    const at = `context.questions.${id}`

    if (!isRecord(question)) {
      throw fail(`${at} must be a question object, got ${describeValue(question)}`)
    }

    if (typeof question.instructions !== 'string') {
      throw fail(`${at}.instructions must be a string`)
    }

    const { criteria } = question

    if (question.type === 'choice') {
      if (!isRecord(criteria) || !isStrings(Object.values(criteria))) {
        throw fail(`${at} is a "choice" question, so criteria must map each label to its meaning`)
      }
    } else if (question.type === 'score') {
      if (!Array.isArray(criteria) || !isStrings(criteria)) {
        throw fail(
          `${at} is a "score" question, so criteria must list the levels as strings, lowest first`,
        )
      }
    } else if (question.type === 'bool') {
      if (
        !isRecord(criteria) ||
        typeof criteria.true !== 'string' ||
        typeof criteria.false !== 'string'
      ) {
        throw fail(
          `${at} is a "bool" question, so criteria must be { true: string, false: string }`,
        )
      }
    } else {
      throw fail(
        `${at}.type must be "choice", "score", or "bool", got ${JSON.stringify(question.type)}`,
      )
    }
  }

  return context as unknown as ClassifierContext
}

const checkImagesContext = (context: unknown): ImagesContext => {
  const fail = (problem: string) =>
    new Error(
      `models.generateImages() ${problem}. Expected context: { input: [{ type: "text", text: <prompt> }, ...optional { type: "image", data: <base64>, mimeType }] }.`,
    )

  if (!isRecord(context)) {
    throw fail(`expects a context object as its second argument, got ${describeValue(context)}`)
  }

  const { input } = context

  if (!Array.isArray(input) || input.length === 0) {
    throw fail(`context.input must be a non-empty array of blocks, got ${describeValue(input)}`)
  }

  input.forEach((block: unknown, index) => {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      return
    }

    if (
      isRecord(block) &&
      block.type === 'image' &&
      typeof block.data === 'string' &&
      typeof block.mimeType === 'string'
    ) {
      return
    }

    throw fail(`context.input[${index}] must be a text or image block, got ${describeValue(block)}`)
  })

  return context as unknown as ImagesContext
}

/** Resolves only by provider and id so script-supplied baseUrl/headers never receive credentials. */
const resolveModel = <TType extends 'classifier' | 'image'>(
  name: string,
  type: TType,
  model: unknown,
  models: Models,
): ModelTypeMap[TType] => {
  const listHint = `List the ${type} models you can use with models.getAvailableOfType("${type}").`

  if (!isRecord(model) || typeof model.provider !== 'string' || typeof model.id !== 'string') {
    throw new Error(
      `${name}() expects ${withArticle(type)} model as its first argument, got ${describeValue(model)}. ${listHint}`,
    )
  }

  const { provider, id } = model
  const resolved = models.getModelOfType(type, provider, id)

  if (resolved !== undefined) {
    return resolved
  }

  const actualType = [...modelTypes].find(
    (other) =>
      other !== type && models.getModelOfType(other as ModelType, provider, id) !== undefined,
  )

  throw new Error(
    actualType
      ? `"${provider}/${id}" is ${withArticle(actualType)} model, not ${withArticle(type)} model. ${listHint}`
      : `Unknown ${type} model "${provider}/${id}". ${listHint}`,
  )
}

const toUsageRequest = (
  model: { provider: string; id: string },
  usage: Usage | undefined,
): ChatUsageRequest | undefined => {
  if (!usage) {
    return undefined
  }

  if (promptTokensOf(usage) === 0 && usage.totalTokens === 0) {
    return undefined
  }

  return {
    input: usage.input,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    output: usage.output,
    ...(usage.imageOutput !== undefined ? { imageOutput: usage.imageOutput } : {}),
    model: { providerId: model.provider, modelId: model.id },
    totalTokens: usage.totalTokens,
  }
}

export const createCodemodeModelsGlobals = (deps: {
  models: Models
  addSideUsage: (requests: readonly ChatUsageRequest[]) => void
  signal?: AbortSignal
}): CodemodeTool[] => {
  const limiter = createLimiter(MAX_CONCURRENT_MODEL_CALLS)
  const withLimit = async <T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> => {
    const combined = deps.signal ? AbortSignal.any([deps.signal, signal]) : signal
    const release = await limiter.acquire(combined)

    try {
      return await fn()
    } finally {
      release()
    }
  }

  return [
    {
      name: 'models.getModelsOfType',
      spread: true,
      execute: (args) => {
        const list = Array.isArray(args) ? args : []

        return deps.models
          .getModelsOfType(toModelType(list[0]), toProvider(list[1]))
          .map(toModelInfo)
      },
    },
    {
      name: 'models.getAvailableOfType',
      spread: true,
      execute: async (args, context) => {
        const list = Array.isArray(args) ? args : []
        const available = await deps.models.getAvailableOfType(
          toModelType(list[0]),
          toProvider(list[1]),
          { signal: deps.signal ? AbortSignal.any([deps.signal, context.signal]) : context.signal },
        )

        return available.map(toModelInfo)
      },
    },
    {
      name: 'models.getModelOfType',
      spread: true,
      execute: (args) => {
        const list = Array.isArray(args) ? args : []
        const [type, provider, id] = list

        if (typeof provider !== 'string' || typeof id !== 'string') {
          throw new Error(
            `models.getModelOfType(type, provider, id) expects three strings, got (${list.map(describeValue).join(', ')}).`,
          )
        }

        const model = deps.models.getModelOfType(toModelType(type), provider, id)

        return model === undefined ? undefined : toModelInfo(model)
      },
    },
    {
      name: 'models.classify',
      spread: true,
      execute: async (args, context) => {
        const list = Array.isArray(args) ? args : []
        const model = resolveModel('models.classify', 'classifier', list[0], deps.models)
        const checked = checkClassifierContext(list[1])

        return withLimit(context.signal, async () => {
          const signal = deps.signal
            ? AbortSignal.any([deps.signal, context.signal])
            : context.signal
          const result = await deps.models.classify(model, checked, {
            signal,
            fetch: providerFetch,
          })
          const usage = toUsageRequest(model, result.usage)

          if (usage) {
            deps.addSideUsage([usage])
          }

          return JSON.parse(JSON.stringify(result))
        })
      },
    },
    {
      name: 'models.generateImages',
      spread: true,
      execute: async (args, context) => {
        const list = Array.isArray(args) ? args : []
        const model = resolveModel('models.generateImages', 'image', list[0], deps.models)
        const checked = checkImagesContext(list[1])

        return withLimit(context.signal, async () => {
          const signal = deps.signal
            ? AbortSignal.any([deps.signal, context.signal])
            : context.signal
          const result = await deps.models.generateImages(model, checked, {
            signal,
            fetch: providerFetch,
          })
          const usage = toUsageRequest(model, result.usage)

          if (usage) {
            deps.addSideUsage([usage])
          }

          return JSON.parse(JSON.stringify(result))
        })
      },
    },
  ]
}
