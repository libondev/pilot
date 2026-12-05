import type { ModelProviderTestFailure } from './model-provider-schema.js'

/** pi puts the HTTP status in the sentence, so the first 4xx/5xx code is the one that ended it. */
const statusIn = (text: string) => {
  const match = /[^\d]?([45]\d{2})(?=[\s:)]|$)/.exec(text)

  return match ? Number(match[1]) : undefined
}

type FailureRule = {
  reason: ModelProviderTestFailure
  /** A sentence fragment, tested beside the status when both are present. */
  pattern?: RegExp
  /** The status that ends the request this way, when the sentence alone is not enough. */
  matches?: (status: number | undefined) => boolean
}

/**
 * The order is the rule: a sentence can name both a quota and a rate limit, so the narrower cause is
 * checked first. A pattern is matched against the lower-cased sentence.
 */
const failureRules: readonly FailureRule[] = [
  {
    reason: 'region',
    pattern: /unsupported_country_region_territory|country, region, or territory not supported/,
  },
  {
    reason: 'quota',
    pattern: /insufficient_quota|exceeded your current quota|credit balance|billing|out of credits/,
  },
  {
    reason: 'rate',
    matches: (status) => status === 429,
    pattern: /rate limit|too many requests/,
  },
  {
    reason: 'model',
    pattern: /model[_ ]not[_ ]found|no such model|model .*(not found|does not exist|not exist)/,
  },
  {
    reason: 'auth',
    matches: (status) => status === 401 || status === 403,
    pattern:
      /invalid[_ ]api[_ ]key|incorrect api key|unauthorized|authentication|permission denied|not authorized/,
  },
  {
    reason: 'endpoint',
    matches: (status) => status === 404,
  },
  {
    reason: 'provider',
    matches: (status) => status !== undefined && status >= 500,
  },
  {
    reason: 'network',
    pattern:
      /econnrefused|enotfound|econnreset|etimedout|fetch failed|network error|socket hang up|getaddrinfo|certificate/,
  },
]

/** A probe reports the reason beside the sentence; a failed chat request picks the sentence from it. */
export const providerFailureOf = (message: string): ModelProviderTestFailure | undefined => {
  const text = message.toLowerCase()
  const status = statusIn(text)

  return failureRules.find(
    (rule) => (rule.matches?.(status) ?? false) || (rule.pattern?.test(text) ?? false),
  )?.reason
}
