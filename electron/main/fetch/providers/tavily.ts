import type { FetchAdapter } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, postJson, stringOf } from '../../web/http.js'
import { remoteFetchTimeoutMs } from '../types.js'

const endpoint = 'https://api.tavily.com/extract'

/**
 * Tavily answers 200 with an empty `results` for a page it could not read, so the failure is read
 * out of `failed_results` rather than from the status code. It returns no title of its own.
 */
export const fetchTavily: FetchAdapter = async (request) => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: { authorization: `Bearer ${request.apiKey ?? ''}` },
    body: { urls: [request.url], format: 'markdown', extract_depth: 'basic' },
    signal: request.signal,
    timeoutMs: remoteFetchTimeoutMs,
  })

  if (!response.ok) {
    throw failureOf('Tavily', response, body, text)
  }

  const results = isRecord(body) && Array.isArray(body.results) ? body.results : []
  const content = results
    .flatMap((value) => (isRecord(value) ? [stringOf(value.raw_content)?.trim() ?? ''] : []))
    .find(Boolean)

  if (!content) {
    const failed = isRecord(body) && Array.isArray(body.failed_results) ? body.failed_results : []
    const reason = failed
      .flatMap((value) => (isRecord(value) ? [stringOf(value.error)?.trim()] : []))
      .find(Boolean)

    throw new Error(`Tavily could not read the page${reason ? `: ${reason}` : '.'}`)
  }

  return { title: '', text: content }
}
