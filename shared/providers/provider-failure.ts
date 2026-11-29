import type { ModelProviderTestFailure } from './model-provider-schema.js'

/** pi puts the HTTP status in the sentence, so the first 4xx/5xx code is the one that ended it. */
const statusIn = (text: string) => {
  const match = /[^\d]?([45]\d{2})(?=[\s:)]|$)/.exec(text)

  return match ? Number(match[1]) : undefined
}

/** A probe reports the reason beside the sentence; a failed chat request picks the sentence from it. */
export const providerFailureOf = (message: string): ModelProviderTestFailure | undefined => {
  const text = message.toLowerCase()
  const status = statusIn(text)

  // A sentence can name both a quota and a rate limit, so the narrower cause is checked first.
  if (
    /unsupported_country_region_territory|country, region, or territory not supported/.test(text)
  ) {
    return 'region'
  }

  if (
    /insufficient_quota|exceeded your current quota|credit balance|billing|out of credits/.test(
      text,
    )
  ) {
    return 'quota'
  }

  if (status === 429 || /rate limit|too many requests/.test(text)) {
    return 'rate'
  }

  if (
    /model[_ ]not[_ ]found|no such model|model .*(not found|does not exist|not exist)/.test(text)
  ) {
    return 'model'
  }

  if (
    status === 401 ||
    status === 403 ||
    /invalid[_ ]api[_ ]key|incorrect api key|unauthorized|authentication|permission denied|not authorized/.test(
      text,
    )
  ) {
    return 'auth'
  }

  if (status === 404) {
    return 'endpoint'
  }

  if (status !== undefined && status >= 500) {
    return 'provider'
  }

  if (
    /econnrefused|enotfound|econnreset|etimedout|fetch failed|network error|socket hang up|getaddrinfo|certificate/.test(
      text,
    )
  ) {
    return 'network'
  }

  return undefined
}
