import type { WebSearchProviderId } from '../../../shared/tools/web-search.js'
import type { SearchHit } from './types.js'
import { LRUCache } from 'lru-cache'

/**
 * Search APIs bill per request, and a model retrying the same query is common. One hour is short
 * enough that a result still reads as current; memory only, so nothing about a query reaches disk.
 */

const ttlMs = 60 * 60 * 1000
const maxEntries = 128

const cache = new LRUCache<string, SearchHit[]>({
  max: maxEntries,
  ttl: ttlMs,
  ttlAutopurge: true,
})

// The limit is part of the key: five results cannot answer a request for ten
const keyOf = (provider: WebSearchProviderId, query: string, limit: number) =>
  [provider, query.trim().replace(/\s+/g, ' ').toLowerCase(), limit].join('\u0000')

export const cachedHits = (
  provider: WebSearchProviderId,
  query: string,
  limit: number,
): SearchHit[] | undefined => cache.get(keyOf(provider, query, limit))?.map((hit) => ({ ...hit }))

/** An empty answer is not cached: it is usually a bad query, not a result worth an hour. */
export const rememberHits = (
  provider: WebSearchProviderId,
  query: string,
  limit: number,
  hits: SearchHit[],
) => {
  if (hits.length) {
    cache.set(keyOf(provider, query, limit), hits)
  }
}
