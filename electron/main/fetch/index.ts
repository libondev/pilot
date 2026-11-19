import type { WebFetchServiceId } from '../../../shared/tools/web-fetch.js'
import type { PageContent } from './types.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { readSettingsOr } from '../../../shared/settings/settings.js'
import {
  defaultWebFetchProvider,
  isWebFetchProvider,
  webFetchNeedsKey,
} from '../../../shared/tools/web-fetch.js'
import { webKeyOf } from '../web/key.js'
import { fetchAdapters } from './providers/index.js'

/** Which provider web_fetch reads through; a hand-edited value falls back to the built-in fetcher. */
export const fetchProviderOf = () => {
  const stored = readSettingsOr()[settingsKeys.tools.webFetchProvider]

  return isWebFetchProvider(stored) ? stored : defaultWebFetchProvider
}

/**
 * A page read through the selected service. The selected service is used strictly: a failure is
 * reported rather than silently retried from this machine, because a retry would send the request to
 * the site from the address the user chose to keep out of it.
 */
export const remoteFetch = async (input: {
  provider: WebFetchServiceId
  url: string
  maxChars: number
  signal?: AbortSignal
}): Promise<PageContent> => {
  const apiKey = await webKeyOf(input.provider)

  if (webFetchNeedsKey(input.provider) && !apiKey) {
    throw new Error(
      `The ${input.provider} fetch provider is selected but no API key is saved. Add one in Settings → Tools → Web fetch, or switch back to the built-in fetcher.`,
    )
  }

  return fetchAdapters[input.provider]({
    url: input.url,
    maxChars: input.maxChars,
    apiKey,
    signal: input.signal,
  })
}
