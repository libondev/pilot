import type { FetchAdapter } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, postJson, stringOf } from '../../web/http.js'
import { remoteFetchTimeoutMs } from '../types.js'

const endpoint = 'https://api.deepseek.com/v1/tools/fetch'

export const fetchDeepSeek: FetchAdapter = async (request) => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: { authorization: `Bearer ${request.apiKey ?? ''}` },
    body: { url: request.url },
    signal: request.signal,
    timeoutMs: remoteFetchTimeoutMs,
  })

  if (!response.ok) {
    throw failureOf('DeepSeek', response, body, text)
  }

  const content = isRecord(body) ? stringOf(body.content)?.trim() : undefined

  if (!content) {
    throw new Error('DeepSeek returned no page content.')
  }

  return { title: isRecord(body) ? (stringOf(body.title)?.trim() ?? '') : '', text: content }
}
