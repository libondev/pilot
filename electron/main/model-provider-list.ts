import type { ModelCostRates } from '../../shared/providers/model-catalog.js'
import type {
  ModelListRequest,
  ModelProviderListResult,
  ModelProviderProtocol,
  ProviderHeaders,
  RemoteModel,
} from '../../shared/providers/model-provider-schema.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import {
  defaultThinkingLevelOf,
  thinkingLevelsOf,
} from '../../shared/providers/default-thinking.js'
import { parseEndpoint, parseProviderHeaders } from '../../shared/providers/model-providers.js'
import { providerFailureText } from '../../shared/providers/provider-failure.js'
import { mergeProviderHeaders } from '../../shared/providers/provider-headers.js'
import { logWarn } from './log.js'

/** A person is waiting on the click, so this gives up long before a chat would. */
const listTimeoutMs = 10_000

const timeoutMessage = (timeoutMs: number) =>
  new AppError('provider.timeout', { seconds: timeoutMs / 1000 }).message

/** Anthropic and Google paginate; a gateway repeating its cursor must not loop forever. */
const maxPages = 20

/** A listing is a few hundred kilobytes; an endpoint answering with more is not sending one. */
const maxBodyBytes = 8 * 1024 * 1024

type ModelListResultFailure = Extract<ModelProviderListResult, { ok: false }>

const failure = (message: string) =>
  ({ ok: false as const, message }) satisfies ModelListResultFailure

const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

const rateOf = (value: unknown) => {
  const rate =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN

  return Number.isFinite(rate) && rate >= 0 ? rate : undefined
}

/** OpenRouter prices per token; the catalog and the form carry USD per million. */
const perMillion = (rate: number) => Math.round(rate * 1_000_000_000_000) / 1_000_000

/**
 * The price shapes gateways put on a model listing: a `cost` object, its nested `text` form, and
 * OpenRouter's per-token `pricing`. A model with no `cost` is not priced, whatever else it carries.
 */
const costOf = (value: unknown): ModelCostRates | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  const cost = isRecord(value.cost) ? value.cost : undefined
  const input = rateOf(cost?.input)
  const output = rateOf(cost?.output)
  const cacheRead = rateOf(cost?.cacheRead) ?? rateOf(cost?.cache_read)
  const cacheWrite = rateOf(cost?.cacheWrite) ?? rateOf(cost?.cache_write)

  if (
    input !== undefined ||
    output !== undefined ||
    cacheRead !== undefined ||
    cacheWrite !== undefined
  ) {
    return {
      input: input ?? 0,
      output: output ?? 0,
      cacheRead: cacheRead ?? 0,
      cacheWrite: cacheWrite ?? 0,
    }
  }

  const text = cost && isRecord(cost.text) ? cost.text : undefined

  if (text) {
    const textInput = isRecord(text.input) ? text.input : undefined
    const textOutput = isRecord(text.output) ? text.output : undefined
    const cache = textInput && isRecord(textInput.cache) ? textInput.cache : undefined
    const inputRate = rateOf(textInput?.price)
    const outputRate = rateOf(textOutput?.price)

    if (inputRate !== undefined || outputRate !== undefined) {
      return {
        input: inputRate ?? 0,
        output: outputRate ?? 0,
        cacheRead: rateOf(cache?.read) ?? 0,
        cacheWrite: rateOf(cache?.write) ?? 0,
      }
    }
  }

  const pricing = isRecord(value.pricing) ? value.pricing : undefined

  if (pricing) {
    const prompt = rateOf(pricing.prompt)
    const completion = rateOf(pricing.completion)

    if (prompt !== undefined || completion !== undefined) {
      return {
        input: perMillion(prompt ?? 0),
        output: perMillion(completion ?? 0),
        cacheRead: perMillion(rateOf(pricing.input_cache_read) ?? 0),
        cacheWrite: perMillion(rateOf(pricing.input_cache_write) ?? 0),
      }
    }
  }

  return undefined
}

/** A limit a listing declares: a finite positive count, floored; anything else names nothing. */
const limitOf = (value: unknown): number | undefined => {
  const limit =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim()
        ? Number(value)
        : Number.NaN

  return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : undefined
}

/**
 * The token limits a listing declares, in each gateway's shape: the routed `top_provider` figures
 * outrank the nominal ones, and vLLM-style `max_model_len` carries no output limit. A figure a
 * listing omits stays absent, so the catalog's figure fills it rather than a default.
 */
const limitsOf = (
  value: unknown,
): { contextWindow?: number | undefined; maxTokens?: number | undefined } => {
  if (!isRecord(value)) {
    return {}
  }

  const routed = isRecord(value.top_provider) ? value.top_provider : undefined
  const declared = isRecord(value.limit) ? value.limit : undefined
  const contextWindow =
    limitOf(routed?.context_length) ??
    limitOf(value.context_length) ??
    limitOf(value.max_model_len) ??
    limitOf(declared?.context) ??
    limitOf(value.inputTokenLimit)
  const maxTokens =
    limitOf(routed?.max_completion_tokens) ??
    limitOf(value.max_completion_tokens) ??
    limitOf(declared?.output) ??
    limitOf(value.outputTokenLimit)

  return { contextWindow, maxTokens }
}

const entryOf = (
  id: string,
  name: string,
  cost: ModelCostRates | undefined,
  source?: Record<string, unknown>,
): RemoteModel | undefined => {
  const trimmed = id.trim()

  if (!trimmed) {
    return undefined
  }

  const label = name.trim()
  const levels = source ? thinkingLevelsOf(source) : []
  const defaultLevel = source ? defaultThinkingLevelOf(source) : undefined
  const { contextWindow, maxTokens } = source ? limitsOf(source) : {}

  return {
    id: trimmed,
    ...(label && label !== trimmed ? { name: label } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(cost ? { cost } : {}),
    ...(levels.length > 0 ? { thinkingLevels: levels } : {}),
    ...(defaultLevel ? { defaultThinkingLevel: defaultLevel } : {}),
  }
}

/** OpenAI-compatible servers answer `{ data }`; a few gateways wrap the same array in `models`. */
const openAiEntry = (value: unknown): RemoteModel | undefined => {
  if (typeof value === 'string') {
    return entryOf(value, '', undefined)
  }

  if (!isRecord(value)) {
    return undefined
  }

  const id = textOf(value.id) || textOf(value.model) || textOf(value.name)

  return entryOf(id, textOf(value.name), costOf(value), value)
}

const anthropicEntry = (value: unknown): RemoteModel | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  return entryOf(textOf(value.id), textOf(value.display_name), costOf(value), value)
}

const googleEntry = (value: unknown): RemoteModel | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  // Google names models `models/gemini-…`; the request wants only the part after the slash
  return entryOf(
    textOf(value.name).replace(/^models\//, '') || textOf(value.id),
    textOf(value.displayName),
    costOf(value),
    value,
  )
}

/** Kept short: the log holds one line per listing, not a second copy of the payload. */
const maxReportedKeys = 40

/** The names a listing uses for the fields that carry a thinking preset, not every capability. */
const thinkingKey = /reason|thinking|effort|mandatory|budget/i

const shapeOf = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `array(${value.length})`
  }

  if (value && typeof value === 'object') {
    return `{${Object.keys(value).join(',')}}`
  }

  return `${typeof value}=${JSON.stringify(value)}`
}

/**
 * The thinking fields a listing carries, named by their path. Inside a matching field every name is
 * reported once: `reasoning` calls its own members `default` and `mandatory`, which the pattern would
 * never match. Arrays are reduced to a length — their indices say nothing.
 */
const thinkingPaths = (
  value: unknown,
  depth: number,
  path: string,
  found: [string, unknown][],
  inside: boolean,
): [string, unknown][] => {
  if (depth > 6 || found.length >= maxReportedKeys || !value || typeof value !== 'object') {
    return found
  }

  for (const [key, child] of Object.entries(value)) {
    // `capabilities` is a container, not a field: what it holds is judged by its own child names.
    const container = key === 'capabilities'

    if (!inside && !container && !thinkingKey.test(key)) {
      continue
    }

    if (container) {
      thinkingPaths(child, depth + 1, path, found, false)
      continue
    }

    const named = path ? `${path}.${key}` : key

    found.push([named, child])

    if (child && typeof child === 'object' && !Array.isArray(child)) {
      thinkingPaths(child, depth + 1, named, found, true)
    }
  }

  return found
}

/**
 * A boolean only says the model thinks, and an empty object or list says the listing named nothing:
 * neither names a preset a request could send.
 */
const namesPreset = (value: unknown) => {
  if (typeof value === 'string') {
    return value.trim().length > 0
  }

  if (Array.isArray(value)) {
    return value.length > 0
  }

  return Boolean(value) && typeof value === 'object' && Object.keys(value as object).length > 0
}

/**
 * The thinking fields this listing sends that no reader recognized. Logged only then: a gateway whose
 * shape is understood, or one that names no preset at all, has nothing to report, and a line per fetch
 * would bury the one fetch that matters.
 */
const reportUnreadShape = (
  request: ModelListRequest,
  entries: readonly unknown[],
  resolved: number,
) => {
  if (resolved > 0) {
    return
  }

  const branches = new Map<string, number>()

  for (const model of entries) {
    if (!isRecord(model)) {
      continue
    }

    for (const [path, value] of thinkingPaths(model, 0, '', [], false)) {
      if (namesPreset(value)) {
        branches.set(
          `${path}:${shapeOf(value)}`,
          (branches.get(`${path}:${shapeOf(value)}`) ?? 0) + 1,
        )
      }
    }
  }

  if (branches.size === 0) {
    return
  }

  const listed = [...branches.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .slice(0, maxReportedKeys)
    .map(([key, count]) => `${key}×${count}`)

  logWarn('provider', `an unrecognized thinking shape came from ${request.baseUrl}`, {
    protocol: request.protocol,
    models: entries.length,
    thinking: listed,
  })
}

type Cursor = {
  afterId?: string
  pageToken?: string
}

type ModelListPage = {
  models: RemoteModel[]
  /** The raw array the page carried, so the shape behind it can be reported before it is narrowed. */
  entries: readonly unknown[]
  next?: Cursor
}

const entriesOf = <T>(entries: readonly unknown[], read: (value: unknown) => T | undefined) => {
  const parsed: T[] = []

  for (const entry of entries) {
    const model = read(entry)

    if (model) {
      parsed.push(model)
    }
  }

  return parsed
}

const arrayOf = (value: unknown): unknown[] | undefined => {
  if (Array.isArray(value)) {
    return value
  }

  if (!isRecord(value)) {
    return undefined
  }

  if (Array.isArray(value.data)) {
    return value.data
  }

  if (Array.isArray(value.models)) {
    return value.models
  }

  return undefined
}

const parseModelListPage = (
  protocol: ModelProviderProtocol,
  body: unknown,
): ModelListPage | undefined => {
  switch (protocol) {
    case 'anthropic-messages': {
      if (!isRecord(body) || !Array.isArray(body.data)) {
        return undefined
      }

      const lastId = textOf(body.last_id)
      const cursor = body.has_more === true && lastId ? { afterId: lastId } : undefined

      return {
        models: entriesOf(body.data, anthropicEntry),
        entries: body.data,
        ...(cursor ? { next: cursor } : {}),
      }
    }
    case 'google-generative-ai': {
      if (!isRecord(body) || !Array.isArray(body.models)) {
        return undefined
      }

      const token = textOf(body.nextPageToken)

      return {
        models: entriesOf(body.models, googleEntry),
        entries: body.models,
        ...(token ? { next: { pageToken: token } } : {}),
      }
    }
    case 'openai-completions':
    case 'openai-responses': {
      const entries = arrayOf(body)

      if (!entries) {
        return undefined
      }

      return { models: entriesOf(entries, openAiEntry), entries }
    }
  }
}

const withoutSlash = (url: string) => url.replace(/\/+$/, '')

/** A discovery route may sit at the API root instead of under the SDK path an OpenAI client uses. */
export const modelListBases = (protocol: ModelProviderProtocol, baseUrl: string): string[] => {
  const base = withoutSlash(baseUrl)

  if (protocol !== 'openai-completions' && protocol !== 'openai-responses') {
    return [base]
  }

  // `…/go/openai/v1` names the SDK mount; the vendor lists at `…/go/v1`
  const alternate = base.replace(/\/openai(?=\/v\d+(?:\/|$))/i, '')

  return alternate === base ? [base] : [base, alternate]
}

/** A base URL that already names `v1` is kept as is. */
export const modelListUrl = (
  protocol: ModelProviderProtocol,
  baseUrl: string,
  cursor: Cursor = {},
): string => {
  const base = withoutSlash(baseUrl)

  switch (protocol) {
    case 'anthropic-messages': {
      const url = new URL(`${base.replace(/\/v1$/i, '')}/v1/models`)
      url.searchParams.set('limit', '1000')

      if (cursor.afterId) {
        url.searchParams.set('after_id', cursor.afterId)
      }

      return url.href
    }
    case 'google-generative-ai': {
      const url = new URL(`${base}/models`)
      url.searchParams.set('pageSize', '1000')

      if (cursor.pageToken) {
        url.searchParams.set('pageToken', cursor.pageToken)
      }

      return url.href
    }
    case 'openai-completions':
    case 'openai-responses':
      return `${base}/models`
  }
}

const listHeaders = (request: ModelListRequest, key: string | undefined): ProviderHeaders => {
  const headers: ProviderHeaders = { Accept: 'application/json' }

  switch (request.protocol) {
    case 'anthropic-messages':
      headers['anthropic-version'] = '2023-06-01'

      if (key) {
        headers['x-api-key'] = key
      }

      break
    case 'google-generative-ai':
      if (key) {
        headers['x-goog-api-key'] = key
      }

      break
    case 'openai-completions':
    case 'openai-responses':
      if (key) {
        headers.Authorization = `Bearer ${key}`
      }

      break
  }

  return mergeProviderHeaders(headers, request.headers)
}

const detailOfBody = async (response: Response): Promise<string> => {
  const text = (await response.text()).trim()

  if (!text) {
    return ''
  }

  try {
    const parsed: unknown = JSON.parse(text)

    if (isRecord(parsed)) {
      const error = isRecord(parsed.error) ? parsed.error : parsed

      if (typeof error.message === 'string') {
        return error.message.trim()
      }

      if (typeof parsed.error === 'string') {
        return parsed.error.trim()
      }

      if (typeof parsed.message === 'string') {
        return parsed.message.trim()
      }
    }
  } catch {
    // Not JSON: the raw body is the only sentence the endpoint gave
  }

  return text.replace(/\s+/g, ' ').slice(0, 300)
}

/** A missing or unreadable length reads as zero: only a header that promises too much counts. */
const oversized = (response: Response) => {
  const length = Number(response.headers.get('content-length'))

  return Number.isFinite(length) && length > maxBodyBytes
}

const discardBody = async (response: Response) => {
  await response.body?.cancel().catch(() => undefined)
}

const failureOfResponse = async (response: Response): Promise<ModelListResultFailure> => {
  if (oversized(response)) {
    await discardBody(response)

    return failure(new AppError('provider.bodyTooLarge').message)
  }

  const detail = await detailOfBody(response)

  return failure(
    providerFailureText({
      status: response.status,
      statusText: response.statusText,
      detail,
    }),
  )
}

/** Ids are ASCII, so a byte comparison orders them without the locale's collation. */
const byId = (left: RemoteModel, right: RemoteModel) => {
  if (left.id === right.id) {
    return 0
  }

  return left.id < right.id ? -1 : 1
}

const finish = (models: RemoteModel[]): RemoteModel[] => {
  const seen = new Set<string>()
  const result: RemoteModel[] = []

  for (const model of models) {
    const id = model.id.trim()

    if (!id || seen.has(id)) {
      continue
    }

    seen.add(id)
    result.push({
      id,
      ...(model.name ? { name: model.name } : {}),
      ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
      ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
      ...(model.cost ? { cost: model.cost } : {}),
      ...(model.thinkingLevels?.length ? { thinkingLevels: model.thinkingLevels } : {}),
      ...(model.defaultThinkingLevel ? { defaultThinkingLevel: model.defaultThinkingLevel } : {}),
    })
  }

  return result.sort(byId)
}

const sameCursor = (left: Cursor | undefined, right: Cursor) =>
  left?.afterId === right.afterId && left?.pageToken === right.pageToken

/** Pagination is followed to the end because Anthropic and Google return a page at a time. */
export const listProviderModels = async (
  request: ModelListRequest,
  key: string | undefined,
  requestFetch: typeof fetch = fetch,
  timeoutMs: number = listTimeoutMs,
): Promise<ModelProviderListResult> => {
  const headers = listHeaders(request, key)
  const bases = modelListBases(request.protocol, request.baseUrl)
  // One clock for the whole listing: pages and the alternate base must not each start another wait.
  const signal = AbortSignal.timeout(timeoutMs)
  const collected: RemoteModel[] = []
  // Only for the shape report: the parsed models have already dropped every field it looks for
  const entries: unknown[] = []
  let baseIndex = 0
  let cursor: Cursor | undefined
  let cut = false

  for (let page = 0; page < maxPages; page += 1) {
    let response: Response | undefined

    // A route the gateway does not serve is the one hint that the listing sits at the other base.
    for (;;) {
      let url: string

      try {
        url = modelListUrl(request.protocol, bases[baseIndex] ?? '', cursor)
      } catch {
        return failure(new AppError('provider.baseUrlInvalid').message)
      }

      try {
        response = await requestFetch(url, { headers, signal })
      } catch (error) {
        return signal.aborted ? failure(timeoutMessage(timeoutMs)) : failure(messageOf(error))
      }

      if (response.ok) {
        break
      }

      if ((response.status === 404 || response.status === 405) && baseIndex + 1 < bases.length) {
        await discardBody(response)
        baseIndex += 1
        cursor = undefined
        continue
      }

      try {
        return await failureOfResponse(response)
      } catch (error) {
        return signal.aborted ? failure(timeoutMessage(timeoutMs)) : failure(messageOf(error))
      }
    }

    if (!response) {
      return failure(new AppError('provider.noResponse').message)
    }

    if (oversized(response)) {
      await discardBody(response)

      return failure(new AppError('provider.bodyTooLarge').message)
    }

    let body: unknown

    try {
      body = await response.json()
    } catch {
      return signal.aborted
        ? failure(timeoutMessage(timeoutMs))
        : failure(new AppError('provider.invalidResponse').message)
    }

    const parsed = parseModelListPage(request.protocol, body)

    if (!parsed) {
      return failure(new AppError('provider.invalidList').message)
    }

    collected.push(...parsed.models)
    entries.push(...parsed.entries)

    if (!parsed.next || sameCursor(cursor, parsed.next)) {
      break
    }

    cursor = parsed.next
    cut = page + 1 === maxPages
  }

  if (cut) {
    logWarn(
      'provider',
      `the model list from ${request.baseUrl} was cut at ${maxPages} pages`,
      `${collected.length} models kept`,
    )
  }

  reportUnreadShape(
    request,
    entries,
    collected.filter((model) => model.defaultThinkingLevel).length,
  )

  return { ok: true, models: finish(collected) }
}

export const parseModelListRequest = (value: unknown): ModelListRequest => {
  if (!isRecord(value)) {
    throw new AppError('models.draft.notObject')
  }

  const { baseUrl, protocol, auth } = parseEndpoint(value)
  const headers = parseProviderHeaders(value.headers)
  const providerId = typeof value.providerId === 'string' ? value.providerId.trim() : ''
  const apiKey = typeof value.apiKey === 'string' ? value.apiKey.trim() : ''

  return {
    baseUrl,
    protocol,
    auth,
    ...(providerId ? { providerId } : {}),
    ...(headers ? { headers } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(value.removeApiKey === true ? { removeApiKey: true } : {}),
  }
}
