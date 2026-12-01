import type { SearchHit, SearchRequest } from '../types.js'
import { isRecord, messageOf } from '../../../../shared/core/guards.js'
import {
  failureOf,
  hitOf,
  isAbort,
  postJson,
  snippetOf,
  stringOf,
  truncate,
} from '../../web/http.js'
import { searchQueryLimits } from '../types.js'

/**
 * Exa has two faces: the REST API a key unlocks, and a hosted JSON-RPC endpoint that answers without
 * one. The free one is a text block from the basic tool or raw Exa JSON from the advanced tool, so
 * both shapes are parsed here.
 */

const restUrl = 'https://api.exa.ai/search'
const mcpUrl = 'https://mcp.exa.ai/mcp'

const freeLimitMessage =
  "Exa's free search is rate-limited right now. Add an Exa API key in Settings → Tools → Web search, or choose another provider."

const toHits = (items: unknown[], limit: number): SearchHit[] =>
  items.slice(0, limit).flatMap((value) => {
    if (!isRecord(value)) {
      return []
    }

    const highlights = Array.isArray(value.highlights)
      ? value.highlights.filter((part): part is string => typeof part === 'string').join(' ')
      : ''
    const hit = hitOf(
      stringOf(value.title),
      stringOf(value.url),
      snippetOf(highlights, stringOf(value.summary), stringOf(value.text)),
      stringOf(value.publishedDate),
    )

    return hit ? [hit] : []
  })

const searchRest = async (request: SearchRequest, apiKey: string) => {
  const { response, body, text } = await postJson({
    url: restUrl,
    headers: { 'x-api-key': apiKey },
    body: {
      query: truncate(request.query, searchQueryLimits.exa),
      numResults: request.limit,
      type: 'auto',
      contents: { highlights: true },
    },
    signal: request.signal,
  })

  if (!response.ok) {
    throw failureOf('Exa', response, body, text)
  }

  const results = isRecord(body) && Array.isArray(body.results) ? body.results : []

  return toHits(results, request.limit)
}

type Envelope = {
  result?: {
    content?: { type?: string; text?: string }[]
    isError?: boolean
    _meta?: Record<string, unknown>
  }
  error?: { code?: number; message?: string }
}

const asEnvelope = (value: unknown): Envelope | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  return isRecord(value.result) || isRecord(value.error) ? (value as Envelope) : undefined
}

const envelopeOf = (body: unknown, text: string) => {
  const direct = asEnvelope(body)

  if (direct) {
    return direct
  }

  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) {
      continue
    }

    try {
      const parsed = asEnvelope(JSON.parse(line.slice(5).trim()))

      if (parsed) {
        return parsed
      }
    } catch {
      // Another data line may still carry the response
    }
  }

  throw new Error('Exa returned an unreadable response.')
}

const textOf = (envelope: Envelope) =>
  envelope.result?.content
    ?.find((item) => item.type === 'text' && typeof item.text === 'string' && item.text.trim())
    ?.text?.trim() ?? ''

const callMcp = async (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => {
  const { response, body, text } = await postJson({
    url: `${mcpUrl}?tools=${tool}`,
    headers: { accept: 'application/json, text/event-stream' },
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    },
    signal,
  })

  if (!response.ok) {
    throw failureOf('Exa', response, body, text)
  }

  const envelope = envelopeOf(body, text)

  if (envelope.error) {
    throw new Error(
      `Exa error${envelope.error.code ? ` ${envelope.error.code}` : ''}: ${envelope.error.message ?? 'unknown error'}`,
    )
  }

  if (envelope.result?._meta?.['ai.exa/rateLimited'] === true) {
    throw new Error(freeLimitMessage)
  }

  if (envelope.result?.isError) {
    throw new Error(textOf(envelope).slice(0, 300) || 'Exa returned an error.')
  }

  return textOf(envelope)
}

const fromText = (text: string) =>
  text.split(/(?=^Title: )/m).flatMap((block) => {
    const title = /^Title: (.+)$/m.exec(block)?.[1]?.trim() ?? ''
    const url = /^URL: (.+)$/m.exec(block)?.[1]?.trim() ?? ''
    const publishedAt = /^Published: (.+)$/m.exec(block)?.[1]?.trim()

    if (!url) {
      return []
    }

    const textAt = block.indexOf('\nText: ')
    const highlightsAt = block.indexOf('\nHighlights:')
    let start = -1

    if (textAt >= 0) {
      start = textAt + 7
    } else if (highlightsAt >= 0) {
      start = highlightsAt + 13
    }
    const snippet =
      start >= 0
        ? block
            .slice(start)
            .replace(/\n---\s*$/, '')
            .trim()
        : ''

    return [{ title, url, snippet: snippetOf(snippet), ...(publishedAt ? { publishedAt } : {}) }]
  })

const parseMcp = (text: string, limit: number): SearchHit[] => {
  try {
    const parsed = JSON.parse(text) as unknown
    const results = isRecord(parsed) && Array.isArray(parsed.results) ? parsed.results : []

    if (results.length) {
      return toHits(results, limit)
    }
  } catch {
    // The basic tool answers a formatted text block, not JSON
  }

  return fromText(text)
    .slice(0, limit)
    .flatMap((block) => {
      const hit = hitOf(block.title, block.url, block.snippet, block.publishedAt)

      return hit ? [hit] : []
    })
}

export const searchExa = async (request: SearchRequest): Promise<SearchHit[]> => {
  if (request.apiKey) {
    return searchRest(request, request.apiKey)
  }

  const query = truncate(request.query, searchQueryLimits.exa)

  try {
    const text = await callMcp(
      'web_search_advanced_exa',
      { query, numResults: request.limit, enableHighlights: true },
      request.signal,
    )

    return parseMcp(text, request.limit)
  } catch (error) {
    if (isAbort(error) || /rate|limit|quota|429/i.test(messageOf(error))) {
      throw error
    }

    // Not every deployment exposes the advanced tool; the basic one still returns results
    const text = await callMcp(
      'web_search_exa',
      { query, numResults: request.limit },
      request.signal,
    )

    return parseMcp(text, request.limit)
  }
}
