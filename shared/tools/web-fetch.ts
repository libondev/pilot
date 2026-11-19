/**
 * The services web_fetch can read a page with, shared by the main process, the settings page and the
 * preload. `local` is the fetcher built into the app; Jina is the only service that works without a
 * key, on a rate-limited endpoint.
 */
export const webFetchProviders = [
  'local',
  'jina',
  'firecrawl',
  'tavily',
  'exa',
  'deepseek',
] as const

export type WebFetchProviderId = (typeof webFetchProviders)[number]

/** The services that read the page on their own network; `local` reads it from this machine. */
export type WebFetchServiceId = Exclude<WebFetchProviderId, 'local'>

export const defaultWebFetchProvider: WebFetchProviderId = 'local'

export const isWebFetchProvider = (value: unknown): value is WebFetchProviderId =>
  typeof value === 'string' && (webFetchProviders as readonly string[]).includes(value)

export const isWebFetchService = (provider: WebFetchProviderId): provider is WebFetchServiceId =>
  provider !== 'local'

/** The built-in fetcher needs no key and Jina's free reader works without one; the rest do. */
export const webFetchNeedsKey = (provider: WebFetchProviderId) =>
  provider !== 'local' && provider !== 'jina'
