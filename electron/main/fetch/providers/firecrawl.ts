import type { FetchAdapter } from '../types.js'
import { isRecord } from '../../../../shared/core/guards.js'
import { failureOf, messageFrom, postJson, stringOf } from '../../web/http.js'
import { remoteFetchTimeoutMs } from '../types.js'

const endpoint = 'https://api.firecrawl.dev/v2/scrape'

export const fetchFirecrawl: FetchAdapter = async (request) => {
  const { response, body, text } = await postJson({
    url: endpoint,
    headers: { authorization: `Bearer ${request.apiKey ?? ''}` },
    body: {
      url: request.url,
      formats: ['markdown'],
      onlyMainContent: true,
      // Its own default is two days of cache; a page read for the current answer should be live
      maxAge: 0,
    },
    signal: request.signal,
    timeoutMs: remoteFetchTimeoutMs,
  })

  if (!response.ok) {
    throw failureOf('Firecrawl', response, body, text)
  }

  const data = isRecord(body) && isRecord(body.data) ? body.data : undefined

  if (!data) {
    throw new Error(
      `Firecrawl returned no page${messageFrom(body, text) ? `: ${messageFrom(body, text)}` : '.'}`,
    )
  }

  const metadata = isRecord(data.metadata) ? data.metadata : {}

  return {
    title: stringOf(metadata.title)?.trim() ?? '',
    text: stringOf(data.markdown)?.trim() ?? '',
  }
}
