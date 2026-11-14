import type { ModelProviderTestFailure } from './model-provider-schema.js'

/**
 * pi keeps the provider's HTTP status in the sentence, as `<status>: <body>` or with a provider
 * prefix, so the first four-hundred code is the status the request ended with.
 */
const statusIn = (text: string) => {
  const match = /[^\d]?([45]\d{2})(?=[\s:)]|$)/.exec(text)

  return match ? Number(match[1]) : undefined
}

/**
 * Whose problem a provider's failure sentence names, or undefined when it names none of them.
 *
 * The provider's own sentence is what says whether the key, the endpoint or the model is the wrong
 * one; this only classifies it. Two callers want the same answer for different reasons: a
 * connectivity probe reports the reason next to the sentence, and a failed chat request picks the
 * sentence the user reads from the reason. An unclassified failure stays on the raw sentence rather
 * than guessing at a cause.
 */
export const providerFailureOf = (message: string): ModelProviderTestFailure | undefined => {
  const text = message.toLowerCase()
  const status = statusIn(text)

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
