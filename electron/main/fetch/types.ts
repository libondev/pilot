/**
 * A service reads the page on its own network, so a page this machine cannot reach — blocked by
 * region, by a JavaScript wall, by an anti-bot challenge — is often readable through it. Reading a
 * page is slower than answering a search query, which is why the timeout is longer here.
 */
export const remoteFetchTimeoutMs = 30_000

/** What every service's answer is normalized to: what the built-in fetcher would have produced. */
export type PageContent = { title: string; text: string }

export type FetchRequest = {
  url: string
  /** Where the service takes a cap, it is passed along; the result is cut at this length anyway. */
  maxChars: number
  apiKey?: string
  signal?: AbortSignal
}

export type FetchAdapter = (request: FetchRequest) => Promise<PageContent>
