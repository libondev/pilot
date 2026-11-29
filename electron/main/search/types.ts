import type { WebSearchProviderId } from '../../../shared/tools/web-search.js'

/** The provider's own query cap; the cache keys on the truncated text, which is what is sent. */
export const searchQueryLimits: Record<WebSearchProviderId, number> = {
  exa: 200,
  deepseek: 128,
  zhipu: 70,
  volcano: 100,
  baidu: 200,
  bocha: 200,
}

/** One normalized result; every provider's shape ends up here. */
export type SearchHit = {
  title: string
  url: string
  snippet: string
  publishedAt?: string
}

export type SearchRequest = {
  query: string
  limit: number
  apiKey?: string
  signal?: AbortSignal
}

export type SearchAdapter = (request: SearchRequest) => Promise<SearchHit[]>
