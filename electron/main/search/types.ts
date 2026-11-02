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
