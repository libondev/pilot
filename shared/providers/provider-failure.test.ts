import { describe, expect, it } from 'vite-plus/test'
import { providerFailureOf } from './provider-failure.js'

describe('providerFailureOf', () => {
  it('reads a region block before anything else', () => {
    expect(
      providerFailureOf(
        'unsupported_country_region_territory: country, region, or territory not supported',
      ),
    ).toBe('region')
  })

  it('prefers quota over a sentence that also mentions a rate limit', () => {
    expect(providerFailureOf('429 rate limit reached: insufficient_quota')).toBe('quota')
  })

  it('classifies by status when the sentence says nothing', () => {
    expect(providerFailureOf('request failed with 429')).toBe('rate')
    expect(providerFailureOf('HTTP 401')).toBe('auth')
    expect(providerFailureOf('HTTP 404')).toBe('endpoint')
    expect(providerFailureOf('HTTP 503')).toBe('provider')
  })

  it('classifies a rate limit by its sentence', () => {
    expect(providerFailureOf('Too Many Requests')).toBe('rate')
  })

  it('names a missing model and an invalid key', () => {
    expect(providerFailureOf('model not found')).toBe('model')
    expect(providerFailureOf('invalid_api_key')).toBe('auth')
  })

  it('treats a transport failure as network', () => {
    expect(providerFailureOf('read ECONNRESET')).toBe('network')
    expect(providerFailureOf('fetch failed')).toBe('network')
  })

  it('leaves an unrecognised sentence unclassified', () => {
    expect(providerFailureOf('something else went wrong')).toBeUndefined()
  })
})
