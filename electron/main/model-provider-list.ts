import type { ModelCostRates, ModelModalities } from '../../shared/providers/model-catalog.js'
import type {
  ModelListRequest,
  ModelProviderListResult,
  ModelProviderProtocol,
  ModelRole,
  ProviderHeaders,
  RemoteModel,
} from '../../shared/providers/model-provider-schema.js'
import { mergeHeaders } from '@earendil-works/pi-ai'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { thinkingDeclarationOf } from '../../shared/providers/default-thinking.js'
import { catalogRolesOf } from '../../shared/providers/model-catalog.js'
import { parseEndpoint, parseProviderHeaders } from '../../shared/providers/model-providers.js'
import { providerFailureText } from '../../shared/providers/provider-failure.js'
import { logWarn } from './log.js'

const listTimeoutMs = 10_000
const maxPages = 20
const maxBodyBytes = 8 * 1024 * 1024

type Failure = Extract<ModelProviderListResult, { ok: false }>
type Cursor = { afterId?: string; pageToken?: string }

const fail = (message: string): Failure => ({ ok: false, message })
const timeoutFail = (ms: number) =>
  fail(new AppError('provider.timeout', { seconds: ms / 1000 }).message)
const textOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const numOf = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}
const rateOf = (value: unknown) => {
  const n = numOf(value)
  return n !== undefined && n >= 0 ? n : undefined
}
const limitOf = (value: unknown) => {
  const n = numOf(value)
  return n !== undefined && n > 0 ? Math.floor(n) : undefined
}
/** OpenRouter prices per token; the catalog and form store USD per million. */
const perMillion = (rate: number) => Math.round(rate * 1_000_000_000_000) / 1_000_000

const costOf = (value: Record<string, unknown>): ModelCostRates | undefined => {
  const cost = isRecord(value.cost) ? value.cost : undefined
  if (cost) {
    const input = rateOf(cost.input)
    const output = rateOf(cost.output)
    const cacheRead = rateOf(cost.cacheRead) ?? rateOf(cost.cache_read)
    const cacheWrite = rateOf(cost.cacheWrite) ?? rateOf(cost.cache_write)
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
    const text = isRecord(cost.text) ? cost.text : undefined
    const textIn = text && isRecord(text.input) ? text.input : undefined
    const textOut = text && isRecord(text.output) ? text.output : undefined
    const inputRate = rateOf(textIn?.price)
    const outputRate = rateOf(textOut?.price)
    if (inputRate !== undefined || outputRate !== undefined) {
      const cache = textIn && isRecord(textIn.cache) ? textIn.cache : undefined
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

const stringListOf = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined
  }
  const list = value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().toLowerCase())
  return list.length > 0 ? [...new Set(list)] : undefined
}

const modalitiesOf = (source: Record<string, unknown>): ModelModalities | undefined => {
  const direct = isRecord(source.modalities) ? source.modalities : undefined
  const directIn = stringListOf(direct?.input)
  const directOut = stringListOf(direct?.output)
  if (directIn && directOut) {
    return { input: directIn, output: directOut }
  }

  const arch = isRecord(source.architecture) ? source.architecture : undefined
  const archIn = stringListOf(arch?.input_modalities)
  const archOut = stringListOf(arch?.output_modalities)
  if (archIn && archOut) {
    return { input: archIn, output: archOut }
  }

  return undefined
}

const googleDecisionMethods = new Set(['decide', 'generatedecisions', 'classify'])

const rolesOf = (
  source: Record<string, unknown>,
  modalities: ModelModalities | undefined,
  protocol?: ModelProviderProtocol,
): ModelRole[] | undefined => {
  const declaredType =
    typeof source.type === 'string' ? source.type.trim().toLowerCase() : undefined
  const fromCatalogShape = catalogRolesOf({ type: declaredType, modalities })
  if (fromCatalogShape) {
    return fromCatalogShape
  }

  if (protocol === 'google-generative-ai') {
    const methods = stringListOf(source.supportedGenerationMethods)
    if (methods && !methods.includes('generatecontent')) {
      if (methods.some((method) => googleDecisionMethods.has(method))) {
        return ['decision']
      }
      if (methods.includes('predict')) {
        return ['image']
      }
    }
  }

  return undefined
}

const entryOf = (
  id: string,
  name: string,
  source?: Record<string, unknown>,
  protocol?: ModelProviderProtocol,
): RemoteModel | undefined => {
  const trimmed = id.trim()
  if (!trimmed) {
    return undefined
  }
  const label = name.trim()
  const cost = source ? costOf(source) : undefined
  const modalities = source ? modalitiesOf(source) : undefined
  const roles = source ? rolesOf(source, modalities, protocol) : undefined
  const routed = source && isRecord(source.top_provider) ? source.top_provider : undefined
  const declared = source && isRecord(source.limit) ? source.limit : undefined
  const contextWindow = source
    ? (limitOf(routed?.context_length) ??
      limitOf(source.context_length) ??
      limitOf(source.max_model_len) ??
      limitOf(declared?.context) ??
      limitOf(source.inputTokenLimit))
    : undefined
  const maxTokens = source
    ? (limitOf(routed?.max_completion_tokens) ??
      limitOf(source.max_completion_tokens) ??
      limitOf(declared?.output) ??
      limitOf(source.outputTokenLimit))
    : undefined
  const thinking = source ? thinkingDeclarationOf(source) : undefined

  return {
    id: trimmed,
    name: label && label !== trimmed ? label : undefined,
    contextWindow,
    maxTokens,
    cost,
    modalities,
    roles,
    thinkingLevels: thinking?.levels.length ? thinking.levels : undefined,
    defaultThinkingLevel: thinking?.defaultLevel,
  }
}

const parseEntries = (list: readonly unknown[], protocol: ModelProviderProtocol): RemoteModel[] => {
  const parsed: RemoteModel[] = []
  for (const item of list) {
    let model: RemoteModel | undefined
    if (protocol === 'anthropic-messages') {
      if (isRecord(item)) {
        model = entryOf(textOf(item.id), textOf(item.display_name), item, protocol)
      }
    } else if (protocol === 'google-generative-ai') {
      if (isRecord(item)) {
        model = entryOf(
          textOf(item.name).replace(/^models\//, '') || textOf(item.id),
          textOf(item.displayName),
          item,
          protocol,
        )
      }
    } else if (typeof item === 'string') {
      model = entryOf(item, '', undefined, protocol)
    } else if (isRecord(item)) {
      model = entryOf(
        textOf(item.id) || textOf(item.model) || textOf(item.name),
        textOf(item.name),
        item,
        protocol,
      )
    }
    if (model) {
      parsed.push(model)
    }
  }
  return parsed
}

const parsePage = (
  protocol: ModelProviderProtocol,
  body: unknown,
): { models: RemoteModel[]; next?: Cursor } | undefined => {
  if (protocol === 'anthropic-messages') {
    if (!isRecord(body) || !Array.isArray(body.data)) {
      return undefined
    }
    const lastId = textOf(body.last_id)
    return {
      models: parseEntries(body.data, protocol),
      next: body.has_more === true && lastId ? { afterId: lastId } : undefined,
    }
  }
  if (protocol === 'google-generative-ai') {
    if (!isRecord(body) || !Array.isArray(body.models)) {
      return undefined
    }
    const token = textOf(body.nextPageToken)
    return {
      models: parseEntries(body.models, protocol),
      next: token ? { pageToken: token } : undefined,
    }
  }
  let items: unknown[] | undefined
  if (Array.isArray(body)) {
    items = body
  } else if (isRecord(body) && Array.isArray(body.data)) {
    items = body.data
  } else if (isRecord(body) && Array.isArray(body.models)) {
    items = body.models
  }
  return items ? { models: parseEntries(items, protocol) } : undefined
}

const withoutSlash = (url: string) => url.replace(/\/+$/, '')

/** OpenAI-compatible SDK mounts (`.../openai/v1`) sometimes serve `/models` at the parent API root. */
export const modelListBases = (protocol: ModelProviderProtocol, baseUrl: string): string[] => {
  const base = withoutSlash(baseUrl)
  if (protocol !== 'openai-completions' && protocol !== 'openai-responses') {
    return [base]
  }
  const alternate = base.replace(/\/openai(?=\/v\d+(?:\/|$))/i, '')
  return alternate === base ? [base] : [base, alternate]
}

export const modelListUrl = (
  protocol: ModelProviderProtocol,
  baseUrl: string,
  cursor: Cursor = {},
): string => {
  const base = withoutSlash(baseUrl)
  if (protocol === 'anthropic-messages') {
    const url = new URL(`${base.replace(/\/v1$/i, '')}/v1/models`)
    url.searchParams.set('limit', '1000')
    if (cursor.afterId) {
      url.searchParams.set('after_id', cursor.afterId)
    }
    return url.href
  }
  if (protocol === 'google-generative-ai') {
    const url = new URL(`${base}/models`)
    url.searchParams.set('pageSize', '1000')
    if (cursor.pageToken) {
      url.searchParams.set('pageToken', cursor.pageToken)
    }
    return url.href
  }
  return `${base}/models`
}

const listHeaders = (request: ModelListRequest, key: string | undefined): ProviderHeaders => {
  const headers: ProviderHeaders = { Accept: 'application/json' }
  if (request.protocol === 'anthropic-messages') {
    headers['anthropic-version'] = '2023-06-01'
    if (key) {
      headers['x-api-key'] = key
    }
  } else if (request.protocol === 'google-generative-ai') {
    if (key) {
      headers['x-goog-api-key'] = key
    }
  } else if (key) {
    headers.Authorization = `Bearer ${key}`
  }
  const merged = mergeHeaders(headers, request.headers) ?? headers

  return Object.fromEntries(
    Object.entries(merged).filter((entry): entry is [string, string] => entry[1] !== null),
  )
}

const detailOfBody = async (response: Response): Promise<string> => {
  const text = (await response.text()).trim()
  if (!text) {
    return ''
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (isRecord(parsed)) {
      const err = isRecord(parsed.error) ? parsed.error : parsed
      const candidate = [err.message, parsed.error, parsed.message].find(
        (field): field is string => typeof field === 'string',
      )
      if (candidate !== undefined) {
        return candidate.trim()
      }
    }
  } catch {
    // Plain-text error body; fall through to trimmed snippet.
  }
  return text.replace(/\s+/g, ' ').slice(0, 300)
}

const oversized = (response: Response) => {
  const length = Number(response.headers.get('content-length'))
  return Number.isFinite(length) && length > maxBodyBytes
}
const discardBody = (response: Response) => response.body?.cancel().catch(() => undefined)

export const listProviderModels = async (
  request: ModelListRequest,
  key: string | undefined,
  requestFetch: typeof fetch = fetch,
  timeoutMs: number = listTimeoutMs,
): Promise<ModelProviderListResult> => {
  const headers = listHeaders(request, key)
  const bases = modelListBases(request.protocol, request.baseUrl)
  const signal = AbortSignal.timeout(timeoutMs)
  const seen = new Map<string, RemoteModel>()
  let baseIndex = 0
  let cursor: Cursor | undefined
  let cut = false

  for (let page = 0; page < maxPages; page += 1) {
    let response: Response
    for (;;) {
      let url: string
      try {
        url = modelListUrl(request.protocol, bases[baseIndex] ?? '', cursor)
      } catch {
        return fail(new AppError('provider.baseUrlInvalid').message)
      }
      try {
        response = await requestFetch(url, { headers, signal })
      } catch (error) {
        return signal.aborted ? timeoutFail(timeoutMs) : fail(messageOf(error))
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
      if (oversized(response)) {
        await discardBody(response)
        return fail(new AppError('provider.bodyTooLarge').message)
      }
      try {
        return fail(
          providerFailureText({
            status: response.status,
            statusText: response.statusText,
            detail: await detailOfBody(response),
          }),
        )
      } catch (error) {
        return signal.aborted ? timeoutFail(timeoutMs) : fail(messageOf(error))
      }
    }

    if (oversized(response)) {
      await discardBody(response)
      return fail(new AppError('provider.bodyTooLarge').message)
    }
    let body: unknown
    try {
      body = await response.json()
    } catch {
      return signal.aborted
        ? timeoutFail(timeoutMs)
        : fail(new AppError('provider.invalidResponse').message)
    }
    const parsed = parsePage(request.protocol, body)
    if (!parsed) {
      return fail(new AppError('provider.invalidList').message)
    }
    for (const model of parsed.models) {
      if (!seen.has(model.id)) {
        seen.set(model.id, model)
      }
    }
    if (
      !parsed.next ||
      (cursor?.afterId === parsed.next.afterId && cursor?.pageToken === parsed.next.pageToken)
    ) {
      break
    }
    cursor = parsed.next
    cut = page + 1 === maxPages
  }

  if (cut) {
    logWarn(
      'provider',
      `the model list from ${request.baseUrl} was cut at ${maxPages} pages`,
      `${seen.size} models kept`,
    )
  }
  const models = [...seen.values()].sort((a, b) => {
    if (a.id === b.id) {
      return 0
    }
    return a.id < b.id ? -1 : 1
  })
  return { ok: true, models }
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
    providerId: providerId || undefined,
    headers,
    apiKey: apiKey || undefined,
    removeApiKey: value.removeApiKey === true,
  }
}
