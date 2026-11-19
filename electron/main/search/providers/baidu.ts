import type { JsonResponse } from '../../web/http.js'
import type { SearchHit, SearchRequest } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, hitOf, postJson, snippetOf, stringOf } from '../../web/http.js'

const endpoint = 'https://qianfan.baidubce.com/v2/ai_search/web_search'

const codeOf = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : ''

export const searchBaidu = async (request: SearchRequest): Promise<SearchHit[]> => {
  const body = {
    messages: [{ role: 'user', content: request.query }],
    search_source: 'baidu_search_v2',
    resource_type_filter: [{ type: 'web', top_k: request.limit }],
  }
  const send = (header: 'authorization' | 'x-appbuilder-authorization'): Promise<JsonResponse> =>
    postJson({
      url: endpoint,
      headers: { [header]: `Bearer ${request.apiKey ?? ''}` },
      body,
      signal: request.signal,
    })
  const authFailed = (result: JsonResponse) =>
    result.response.status === 401 ||
    result.response.status === 403 ||
    (isRecord(result.body) && codeOf(result.body.code) === '216003')

  let result = await send('x-appbuilder-authorization')

  // The docs show both header spellings, so a rejected key is retried once with the other one
  if (authFailed(result)) {
    result = await send('authorization')
  }

  if (!result.response.ok) {
    throw failureOf('Baidu', result.response, result.body, result.text)
  }

  const code = isRecord(result.body) ? result.body.code : undefined
  const references =
    isRecord(result.body) && Array.isArray(result.body.references) ? result.body.references : []

  if (!references.length && code !== undefined && codeOf(code) !== '0') {
    throw new Error(
      `Baidu error ${codeOf(code)}: ${stringOf(isRecord(result.body) ? result.body.message : undefined) ?? 'unknown error'}`,
    )
  }

  return references.flatMap((value) => {
    if (!isRecord(value)) {
      return []
    }

    const hit = hitOf(
      stringOf(value.title),
      stringOf(value.url),
      snippetOf(stringOf(value.content)),
      stringOf(value.date),
    )

    return hit ? [hit] : []
  })
}
