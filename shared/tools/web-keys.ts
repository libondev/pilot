import type { WebFetchProviderId } from './web-fetch.js'
import type { WebSearchProviderId } from './web-search.js'

/** A vendor's key is one key whichever tool spends it, so one credential per vendor serves both. */
export type WebKeyProviderId = WebSearchProviderId | WebFetchProviderId

export const webKeyCredentialId = (provider: WebKeyProviderId) => `web-${provider}`

/** Legacy per-tool ids. Still read, and dropped the next time a key is saved. */
export const retiredWebKeyCredentialIds = (provider: WebKeyProviderId) => [
  `web-search-${provider}`,
  `web-fetch-${provider}`,
]

/** Every id the vendor's key may be under, the current one first. */
export const webKeyCredentialIds = (provider: WebKeyProviderId) => [
  webKeyCredentialId(provider),
  ...retiredWebKeyCredentialIds(provider),
]
