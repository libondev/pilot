/**
 * The search services web_search can use, shared by the main process, the settings page and the
 * preload. Exa is the only one that works without a key.
 */
export const webSearchProviders = ['exa', 'deepseek', 'zhipu', 'volcano', 'baidu', 'bocha'] as const

export type WebSearchProviderId = (typeof webSearchProviders)[number]

export const defaultWebSearchProvider: WebSearchProviderId = 'exa'

export const isWebSearchProvider = (value: unknown): value is WebSearchProviderId =>
  typeof value === 'string' && (webSearchProviders as readonly string[]).includes(value)

/** Exa's free endpoint works without a key; every other service needs one. */
export const webSearchNeedsKey = (provider: WebSearchProviderId) => provider !== 'exa'
