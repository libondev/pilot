import type { SearchHit, SearchRequest } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, hitOf, postJson, snippetOf, stringOf, truncate } from '../../web/http.js'
import { searchQueryLimits } from '../types.js'

const endpoint = 'https://api.deepseek.com/v1/tools/search'

export const searchDeepSeek = async (request: SearchRequest): Promise<SearchHit[]> => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: { authorization: `Bearer ${request.apiKey ?? ''}` },
    body: {
      query: truncate(request.query, searchQueryLimits.deepseek),
      count: request.limit,
      need_content: false,
    },
    signal: request.signal,
  })

  if (!response.ok) {
    throw failureOf('DeepSeek', response, body, text)
  }

  const results = isRecord(body) && Array.isArray(body.results) ? body.results : []

  return results.flatMap((value) => {
    if (!isRecord(value)) {
      return []
    }

    const hit = hitOf(
      stringOf(value.title),
      stringOf(value.url),
      snippetOf(stringOf(value.summary), stringOf(value.snippet)),
      stringOf(value.date),
    )

    return hit ? [hit] : []
  })
}
