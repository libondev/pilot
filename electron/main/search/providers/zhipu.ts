import type { SearchHit, SearchRequest } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, hitOf, postJson, snippetOf, stringOf, truncate } from '../../web/http.js'
import { searchQueryLimits } from '../types.js'

const endpoint = 'https://open.bigmodel.cn/api/paas/v4/web_search'

const codeOf = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : ''

export const searchZhipu = async (request: SearchRequest): Promise<SearchHit[]> => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: { authorization: `Bearer ${request.apiKey ?? ''}` },
    body: {
      search_query: truncate(request.query, searchQueryLimits.zhipu),
      search_engine: 'search_std',
      search_intent: false,
      count: request.limit,
    },
    signal: request.signal,
  })

  if (!response.ok) {
    throw failureOf('Zhipu', response, body, text)
  }

  if (isRecord(body) && isRecord(body.error)) {
    const code = codeOf(body.error.code)

    throw new Error(
      `Zhipu error${code ? ` ${code}` : ''}: ${stringOf(body.error.message) ?? 'unknown error'}`,
    )
  }

  const results = isRecord(body) && Array.isArray(body.search_result) ? body.search_result : []

  return results.flatMap((value) => {
    if (!isRecord(value)) {
      return []
    }

    const hit = hitOf(
      stringOf(value.title),
      stringOf(value.link),
      snippetOf(stringOf(value.content)),
      stringOf(value.publish_date),
    )

    return hit ? [hit] : []
  })
}
