import type { FetchAdapter } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, postJson, stringOf } from '../../web/http.js'
import { remoteFetchTimeoutMs } from '../types.js'

const endpoint = 'https://api.exa.ai/contents'

/** Exa reports per-URL failures in `statuses`, so an empty result list is read with its reason. */
export const fetchExa: FetchAdapter = async (request) => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: { 'x-api-key': request.apiKey ?? '' },
    body: {
      urls: [request.url],
      text: { maxCharacters: request.maxChars },
    },
    signal: request.signal,
    timeoutMs: remoteFetchTimeoutMs,
  })

  if (!response.ok) {
    throw failureOf('Exa', response, body, text)
  }

  const results = isRecord(body) && Array.isArray(body.results) ? body.results : []
  const page = results.filter(isRecord).find((value) => Boolean(stringOf(value.text)?.trim()))

  if (!page) {
    const statuses = isRecord(body) && Array.isArray(body.statuses) ? body.statuses : []
    const reason = statuses
      .flatMap((value) => (isRecord(value) ? [stringOf(value.status)?.trim()] : []))
      .find((status) => status && status !== 'success')

    throw new Error(`Exa returned no page content${reason ? ` (status: ${reason})` : '.'}`)
  }

  return {
    title: stringOf(page.title)?.trim() ?? '',
    text: (stringOf(page.text) ?? '').trim(),
  }
}
