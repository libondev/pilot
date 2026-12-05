import type { WebFetchProviderId } from './web-fetch.js'
import type { WebSearchProviderId } from './web-search.js'

/** A vendor's key is one key whichever tool spends it, so one credential per vendor serves both. */
export type WebKeyProviderId = WebSearchProviderId | WebFetchProviderId

export const webKeyCredentialId = (provider: WebKeyProviderId) => `web-${provider}`
