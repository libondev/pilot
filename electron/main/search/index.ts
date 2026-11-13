import type { WebSearchProviderId } from '../../../shared/tools/web-search.js'
import type { SearchHit } from './types.js'
import { messageOf } from '../../../shared/core/guards.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { readSettingsOr } from '../../../shared/settings/settings.js'
import {
  defaultWebSearchProvider,
  isWebSearchProvider,
  webSearchCredentialId,
  webSearchNeedsKey,
} from '../../../shared/tools/web-search.js'
import { credentialStore } from '../credentials.js'
import { cachedHits, rememberHits } from './cache.js'
import { truncate } from './http.js'
import { searchAdapters } from './providers/index.js'
import { searchQueryLimits } from './types.js'

/** What the tool reports: the service actually used, and nothing it had to guess. */
export type WebSearchResult = {
  provider: WebSearchProviderId
  hits: SearchHit[]
}

const providerOf = (): WebSearchProviderId => {
  const stored = readSettingsOr()[settingsKeys.tools.webSearchProvider]

  return isWebSearchProvider(stored) ? stored : defaultWebSearchProvider
}

const keyOf = async (provider: WebSearchProviderId) => {
  const id = webSearchCredentialId(provider)
  let stored = false

  try {
    stored = credentialStore.has(id)
  } catch (error) {
    throw new Error(`The ${provider} search key could not be read: ${messageOf(error)}`)
  }

  if (!stored) {
    return undefined
  }

  try {
    return await credentialStore.get(id)
  } catch (error) {
    throw new Error(`The ${provider} search key could not be read: ${messageOf(error)}`)
  }
}

const normalize = (hits: SearchHit[], limit: number): SearchHit[] => {
  const seen = new Set<string>()
  const out: SearchHit[] = []

  for (const hit of hits) {
    const url = hit.url.trim()

    if (!/^https?:\/\//i.test(url) || seen.has(url)) {
      continue
    }

    seen.add(url)
    out.push({
      title: (hit.title || url).replace(/\s+/g, ' ').trim().slice(0, 200) || url,
      url,
      snippet: hit.snippet.replace(/\s+/g, ' ').trim().slice(0, 500),
      ...(hit.publishedAt ? { publishedAt: hit.publishedAt.slice(0, 40) } : {}),
    })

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

  const apiKey = await keyOf(provider)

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
