import type { WebFetchServiceId } from '../../../../shared/tools/web-fetch.js'
import type { FetchAdapter } from '../types.js'
import { fetchDeepSeek } from './deepseek.js'
import { fetchExa } from './exa.js'
import { fetchFirecrawl } from './firecrawl.js'
import { fetchJina } from './jina.js'
import { fetchTavily } from './tavily.js'

/** One adapter per service; the built-in fetcher has none, because it is the tool itself. */
export const fetchAdapters: Record<WebFetchServiceId, FetchAdapter> = {
  jina: fetchJina,
  firecrawl: fetchFirecrawl,
  tavily: fetchTavily,
  exa: fetchExa,
  deepseek: fetchDeepSeek,
}
