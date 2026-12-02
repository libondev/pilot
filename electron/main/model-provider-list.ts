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
import { parseEndpoint, parseProviderHeaders } from '../../shared/providers/model-providers.js'
import { providerFailureOf } from '../../shared/providers/provider-failure.js'
import { mergeProviderHeaders } from '../../shared/providers/provider-headers.js'
import { logWarn } from './log.js'

/** A person is waiting on the click, so this gives up long before a chat would. */
const listTimeoutMs = 10_000

const timeoutMessage = (timeoutMs: number) =>
  `The endpoint did not answer within ${timeoutMs / 1000}s.`

/** Anthropic and Google paginate; a gateway repeating its cursor must not loop forever. */
const maxPages = 20

/** A listing is a few hundred kilobytes; an endpoint answering with more is not sending one. */
const maxBodyBytes = 8 * 1024 * 1024

type ModelListResultFailure = Extract<ModelProviderListResult, { ok: false }>

const failure = (message: string, reason?: ModelListResultFailure['reason']) => {
  const classified = reason ?? providerFailureOf(message)

  return {
    ok: false as const,
    message,
    ...(classified ? { reason: classified } : {}),
  } satisfies ModelListResultFailure
}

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

const entryOf = (
  id: string,
  name: string,
  cost: ModelCostRates | undefined,
): RemoteModel | undefined => {
  const trimmed = id.trim()

  if (!trimmed) {
    return undefined
  }

  const label = name.trim()

  return {
    id: trimmed,
    ...(label && label !== trimmed ? { name: label } : {}),
    ...(cost ? { cost } : {}),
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

  return entryOf(id, textOf(value.name), costOf(value))
}

const anthropicEntry = (value: unknown): RemoteModel | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  return entryOf(textOf(value.id), textOf(value.display_name), costOf(value))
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
  )
}

type Cursor = {
  afterId?: string
  pageToken?: string
}

type ModelListPage = {
  models: RemoteModel[]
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
        ...(token ? { next: { pageToken: token } } : {}),
      }
    }
    case 'openai-completions':
    case 'openai-responses': {
      const entries = arrayOf(body)

      if (!entries) {
        return undefined
      }

      return { models: entriesOf(entries, openAiEntry) }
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
      const error = parsed.error

      if (isRecord(error) && typeof error.message === 'string') {
        return error.message.trim()
      }

      if (typeof error === 'string') {
        return error.trim()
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
  const status = response.statusText
    ? `${response.status} ${response.statusText}`
    : String(response.status)

  if (oversized(response)) {
    await discardBody(response)

    return failure(`${status}: the response was too large to read.`)
  }

  const detail = await detailOfBody(response)

  return failure(detail ? `${status}: ${detail}` : status)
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
      ...(model.cost ? { cost: model.cost } : {}),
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
        return failure('The base URL is not a valid address.', 'endpoint')
      }

      try {
        response = await requestFetch(url, { headers, signal })
      } catch (error) {
        return signal.aborted
          ? failure(timeoutMessage(timeoutMs), 'timeout')
          : failure(messageOf(error))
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
        return signal.aborted
          ? failure(timeoutMessage(timeoutMs), 'timeout')
          : failure(messageOf(error))
      }
    }

    if (!response) {
      return failure('The endpoint did not answer.', 'network')
    }

    if (oversized(response)) {
      await discardBody(response)

      return failure('The endpoint answered with a body too large to be a model list.', 'endpoint')
    }

    let body: unknown

    try {
      body = await response.json()
    } catch {
      return signal.aborted
        ? failure(timeoutMessage(timeoutMs), 'timeout')
        : failure('The endpoint did not return JSON.', 'endpoint')
    }

    const parsed = parseModelListPage(request.protocol, body)

    if (!parsed) {
      return failure('The endpoint did not return a model list.', 'endpoint')
    }

    collected.push(...parsed.models)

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
