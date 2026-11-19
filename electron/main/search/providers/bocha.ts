import type { SearchHit, SearchRequest } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, hitOf, postJson, snippetOf, stringOf, truncate } from '../../web/http.js'
import { searchQueryLimits } from '../types.js'

const endpoint = 'https://api.bochaai.com/v1/web-search'

const codeOf = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : ''

export const searchBocha = async (request: SearchRequest): Promise<SearchHit[]> => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: { authorization: `Bearer ${request.apiKey ?? ''}` },
    body: {
      query: truncate(request.query, searchQueryLimits.bocha),
      count: request.limit,
      freshness: 'noLimit',
      summary: true,
    },
    signal: request.signal,
  })

  if (!response.ok) {
    throw failureOf('Bocha', response, body, text)
  }

  const code = isRecord(body) ? body.code : undefined

  if (code !== undefined && codeOf(code) !== '200') {
    throw new Error(
      `Bocha error ${codeOf(code)}: ${stringOf(isRecord(body) ? body.msg : undefined) ?? 'unknown error'}`,
    )
  }

  const data = isRecord(body) && isRecord(body.data) ? body.data : undefined
  const results =
    data && isRecord(data.webPages) && Array.isArray(data.webPages.value) ? data.webPages.value : []

  return results.flatMap((value) => {
    if (!isRecord(value)) {
      return []
    }

    const hit = hitOf(
      stringOf(value.name),
      stringOf(value.url),
      snippetOf(stringOf(value.summary), stringOf(value.snippet)),
      stringOf(value.datePublished) ?? stringOf(value.dateLastCrawled),
    )

    return hit ? [hit] : []
  })
}
