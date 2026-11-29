import type { SearchHit } from '../search/types.js'
import { session } from 'electron'
import { isRecord } from '../../../shared/core/guards.js'
import { redactSecrets } from '../../../shared/core/redact.js'
import { truncateText } from '../../../shared/core/text.js'

/**
 * The HTTP half every search and fetch adapter shares. A separate session keeps web API cookies and
 * cache away from both the app and the page fetcher, while Chromium's stack remains what makes the
 * system proxy work for users who need one.
 */

const requestTimeoutMs = 15_000
const apiUserAgent = 'Pilot/0.0.1 (+https://github.com/libondev/pilot)'

let apiSession: ReturnType<typeof session.fromPartition> | undefined

const netSession = () => {
  if (!apiSession) {
    apiSession = session.fromPartition('pilot-web', { cache: false })
    apiSession.setUserAgent(apiUserAgent, 'en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7')
  }

  return apiSession
}

export type JsonResponse = { response: Response; body: unknown; text: string }

export const postJson = async (input: {
  url: string
  body: unknown
  headers?: Record<string, string>
  signal?: AbortSignal
  /** Raised by a caller whose service takes longer than a search query, such as a page extractor. */
  timeoutMs?: number
}): Promise<JsonResponse> => {
  const signals = [AbortSignal.timeout(input.timeoutMs ?? requestTimeoutMs)]

  if (input.signal) {
    signals.push(input.signal)
  }

  const response = await netSession().fetch(input.url, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      ...input.headers,
    },
    body: JSON.stringify(input.body),
    signal: AbortSignal.any(signals),
  })
  const text = await response.text()
  let body: unknown

  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }

  return { response, body, text }
}

const detailOf = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value
  }

  if (!isRecord(value)) {
    return undefined
  }

  for (const key of ['message', 'msg', 'error_msg', 'detail', 'Message']) {
    if (typeof value[key] === 'string') {
      return value[key]
    }
  }

  const error = value.error

  if (typeof error === 'string') {
    return error
  }

  if (isRecord(error)) {
    const nested = detailOf(error)

    if (nested) {
      return nested
    }
  }

  if (isRecord(value.ResponseMetadata)) {
    const nested = detailOf(value.ResponseMetadata.Error)

    if (nested) {
      return nested
    }
  }

  return undefined
}

/** A provider's own sentence, redacted and short enough for a tool result. */
export const messageFrom = (body: unknown, text?: string) => {
  const detail = detailOf(body) ?? (text?.trim() ? text.trim() : undefined)

  return detail ? redactSecrets(detail).replace(/\s+/g, ' ').slice(0, 300) : undefined
}

export const failureOf = (provider: string, response: Response, body: unknown, text?: string) => {
  const detail = messageFrom(body, text)
  const suffix = detail ? `: ${detail}` : '.'

  if (response.status === 401 || response.status === 403) {
    return new Error(`${provider} rejected the API key${suffix}`)
  }

  if (response.status === 402) {
    return new Error(`${provider} says the account has no balance${suffix}`)
  }

  if (response.status === 429) {
    return new Error(
      `${provider} is rate-limiting requests${suffix} Try again later or switch provider.`,
    )
  }

  return new Error(`${provider} returned HTTP ${response.status}${suffix}`)
}

export const isAbort = (error: unknown) =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')

export const truncate = (value: string, max: number) => truncateText(value.trim(), max)

export const stringOf = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** A provider's own error code, which several of them spell as either a number or a string. */
export const codeOf = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : ''

export const dateOf = (value: string | undefined | null) => {
  const text = value?.trim()

  return text && !/^(n\/?a|unknown|—|-)$/i.test(text) ? text.slice(0, 40) : undefined
}

export const snippetOf = (...values: (string | undefined | null)[]) => {
  for (const value of values) {
    const text = value?.replace(/\s+/g, ' ').trim()

    if (text) {
      return text.slice(0, 500)
    }
  }

  return ''
}

export const hitOf = (
  title: string | undefined | null,
  url: string | undefined | null,
  snippet: string,
  publishedAt?: string | null,
): SearchHit | null => {
  const cleanUrl = url?.trim()

  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
    return null
  }

  const cleanTitle = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || cleanUrl
  const date = dateOf(publishedAt)

  return {
    title: cleanTitle,
    url: cleanUrl,
    snippet,
    ...(date ? { publishedAt: date } : {}),
  }
}
