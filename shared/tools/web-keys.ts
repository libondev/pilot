import type { WebFetchProviderId } from './web-fetch.js'
import type { WebSearchProviderId } from './web-search.js'

/**
 * A vendor's key is one key, whichever tool spends it: Exa and DeepSeek issue a single API key that
 * answers both search and fetch. One credential per vendor therefore keeps the user from entering
 * the same key twice, and keeps the two settings from drifting apart.
 */
export type WebKeyProviderId = WebSearchProviderId | WebFetchProviderId

export const webKeyCredentialId = (provider: WebKeyProviderId) => `web-${provider}`

/** Ids an earlier build wrote, one per tool. Still read, and dropped the next time a key is saved. */
export const retiredWebKeyCredentialIds = (provider: WebKeyProviderId) => [
  `web-search-${provider}`,
  `web-fetch-${provider}`,
]

/** Every id the vendor's key may be under, the current one first. */
export const webKeyCredentialIds = (provider: WebKeyProviderId) => [
  webKeyCredentialId(provider),
  ...retiredWebKeyCredentialIds(provider),
]
