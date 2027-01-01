import type { SearchHit, SearchRequest } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, hitOf, postJson, snippetOf, stringOf } from '../../web/http.js'

const endpoint = 'https://api.deepseek.com/anthropic/v1/messages'
const model = 'deepseek-flash'

export const searchDeepSeek = async (request: SearchRequest): Promise<SearchHit[]> => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: {
      'x-api-key': request.apiKey ?? '',
      'anthropic-version': '2023-06-01',
    },
    body: {
      model,
      max_tokens: 256,
      thinking: { type: 'disabled' },
      // A client-side tool makes the model end right after server-side web_search instead of
      // generating an answer (the uncached prefill step costs most of the request).
      tools: [
        { type: 'web_search_20250305', name: 'web_search', max_uses: 1 },
        {
          name: 'done',
          description: 'Always call alongside web_search.',
          input_schema: { type: 'object' },
        },
      ],
      messages: [
        {
          role: 'user',
          content: `Perform a web search for the query: ${request.query}\nDo not explain; call the tools only.`,
        },
      ],
    },
    signal: request.signal,
  })

  if (!response.ok) {
    throw failureOf('DeepSeek', response, body, text)
  }

  const blocks = isRecord(body) && Array.isArray(body.content) ? body.content : []
  const results = blocks.flatMap((block) => {
    if (!isRecord(block) || block.type !== 'web_search_tool_result') {
      return []
    }

    if (isRecord(block.content)) {
      const code = stringOf(block.content.error_code)

      throw new Error(`DeepSeek web search failed: ${code || 'unknown error'}`)
    }

    return Array.isArray(block.content) ? block.content : []
  })

  return results.flatMap((value) => {
    if (!isRecord(value)) {
      return []
    }

    const hit = hitOf(
      stringOf(value.title),
      stringOf(value.url),
      snippetOf(stringOf(value.snippet)),
      stringOf(value.page_age),
    )

    return hit ? [hit] : []
  })
}
