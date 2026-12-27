import type { WebSearchProviderId } from '../../../shared/tools/web-search.js'
import type { SearchHit } from './types.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import {
  defaultWebSearchProvider,
  isWebSearchProvider,
  webSearchNeedsKey,
} from '../../../shared/tools/web-search.js'
import { currentSettings } from '../settings-store.js'
import { hitOf, snippetOf, truncate } from '../web/http.js'
import { webKeyOf } from '../web/key.js'
import { cachedHits, rememberHits } from './cache.js'
import { searchAdapters } from './providers/index.js'

/** The provider's own query cap; the cache keys on the truncated text, which is what is sent. */
const searchQueryLimits: Record<WebSearchProviderId, number> = {
  exa: 200,
  deepseek: 128,
  zhipu: 70,
  volcano: 100,
  baidu: 200,
  bocha: 200,
}

/** What the tool reports: the service actually used, and nothing it had to guess. */
export type WebSearchResult = {
  provider: WebSearchProviderId
  hits: SearchHit[]
}

const providerOf = (): WebSearchProviderId => {
  const stored = currentSettings()[settingsKeys.tools.webSearchProvider]

  return isWebSearchProvider(stored) ? stored : defaultWebSearchProvider
}

const normalize = (hits: SearchHit[], limit: number): SearchHit[] => {
  const seen = new Set<string>()
  const out: SearchHit[] = []

  for (const hit of hits) {
    const clean = hitOf(hit.title, hit.url, snippetOf(hit.snippet), hit.publishedAt)

    if (!clean || seen.has(clean.url)) {
      continue
    }

    seen.add(clean.url)
    out.push(clean)

    if (out.length >= limit) {
      break
    }
  }

  return out
}

export const searchWeb = async (input: {
  query: string
  limit: number
  signal?: AbortSignal
}): Promise<WebSearchResult> => {
  const provider = providerOf()
  const query = truncate(input.query, searchQueryLimits[provider])
  const cached = cachedHits(provider, query, input.limit)

  if (cached) {
    return { provider, hits: cached }
  }

  const apiKey = await webKeyOf(provider)

  if (webSearchNeedsKey(provider) && !apiKey) {
    throw new Error(
      `The ${provider} search provider is selected but no API key is saved. Add one in Settings → Tools → Web search, or switch to Exa (free).`,
    )
  }

  const hits = await searchAdapters[provider]({
    query,
    limit: input.limit,
    apiKey,
    signal: input.signal,
  })
  const normalized = normalize(hits, input.limit)

  rememberHits(provider, query, input.limit, normalized)

  return { provider, hits: normalized }
}
