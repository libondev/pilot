/** The services web_fetch can read a page with; `local` is the app's own fetcher. */
export const webFetchProviders = [
  'local',
  'jina',
  'firecrawl',
  'tavily',
  'exa',
  'deepseek',
] as const

export type WebFetchProviderId = (typeof webFetchProviders)[number]

/** `local` reads the page from this machine; the rest read it on their own network. */
export type WebFetchServiceId = Exclude<WebFetchProviderId, 'local'>

export const defaultWebFetchProvider: WebFetchProviderId = 'local'

export const isWebFetchProvider = (value: unknown): value is WebFetchProviderId =>
  typeof value === 'string' && (webFetchProviders as readonly string[]).includes(value)

export const isWebFetchService = (provider: WebFetchProviderId): provider is WebFetchServiceId =>
  provider !== 'local'

/** The built-in fetcher needs no key and Jina's free reader works without one; the rest do. */
export const webFetchNeedsKey = (provider: WebFetchProviderId) =>
  provider !== 'local' && provider !== 'jina'
