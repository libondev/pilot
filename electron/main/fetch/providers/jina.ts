import type { FetchAdapter } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, messageFrom, postJson, stringOf } from '../../web/http.js'
import { remoteFetchTimeoutMs } from '../types.js'

const endpoint = 'https://r.jina.ai/'

/**
 * Jina answers JSON when its `Accept` header says so, and a title/URL/markdown block otherwise. No
 * key means the free endpoint, which is rate-limited rather than refused.
 */
const contentOf = (body: unknown, text: string) => {
  if (isRecord(body) && isRecord(body.data)) {
    return {
      title: stringOf(body.data.title)?.trim() ?? '',
      text: stringOf(body.data.content)?.trim() ?? '',
    }
  }

  const title = /^Title:\s*(.*)$/m.exec(text)?.[1]?.trim() ?? ''
  const marker = 'Markdown Content:'
  const at = text.indexOf(marker)

  return { title, text: (at === -1 ? text : text.slice(at + marker.length)).trim() }
}

export const fetchJina: FetchAdapter = async (request) => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: request.apiKey ? { authorization: `Bearer ${request.apiKey}` } : undefined,
    body: { url: request.url },
    signal: request.signal,
    timeoutMs: remoteFetchTimeoutMs,
  })

  if (!response.ok) {
    throw failureOf('Jina', response, body, text)
  }

  // A refusal can arrive as 200 with a code of its own
  if (isRecord(body) && typeof body.code === 'number' && body.code !== 200) {
    throw new Error(
      `Jina returned code ${body.code}: ${messageFrom(body, text) ?? 'unknown error'}`,
    )
  }

  return contentOf(body, text)
}
