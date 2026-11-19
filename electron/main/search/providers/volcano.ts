import type { SearchHit, SearchRequest } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, hitOf, postJson, snippetOf, stringOf, truncate } from '../../web/http.js'
import { searchQueryLimits } from '../types.js'

const endpoint = 'https://open.feedcoopapi.com/search_api/web_search'

const codeOf = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : ''

export const searchVolcano = async (request: SearchRequest): Promise<SearchHit[]> => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: { authorization: `Bearer ${request.apiKey ?? ''}` },
    body: {
      Query: truncate(request.query, searchQueryLimits.volcano),
      SearchType: 'web',
      Count: request.limit,
      Filter: { NeedUrl: true },
    },
    signal: request.signal,
  })

  if (!response.ok) {
    throw failureOf('Volcano Engine', response, body, text)
  }

  const meta = isRecord(body) && isRecord(body.ResponseMetadata) ? body.ResponseMetadata : undefined
  const error = meta && isRecord(meta.Error) ? meta.Error : undefined

  if (error) {
    const code = codeOf(error.Code)

    throw new Error(
      `Volcano Engine error${code ? ` ${code}` : ''}: ${stringOf(error.Message) ?? 'unknown error'}`,
    )
  }

  const result = isRecord(body) && isRecord(body.Result) ? body.Result : undefined
  const results = result && Array.isArray(result.WebResults) ? result.WebResults : []

  return results.flatMap((value) => {
    if (!isRecord(value)) {
      return []
    }

    const hit = hitOf(
      stringOf(value.Title),
      stringOf(value.Url),
      snippetOf(stringOf(value.Summary), stringOf(value.Snippet)),
      stringOf(value.PublishTime),
    )

    return hit ? [hit] : []
  })
}
