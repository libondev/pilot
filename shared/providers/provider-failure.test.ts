import { describe, expect, it } from 'vite-plus/test'
import { AppError, errorPayload } from '../core/app-error.js'
import { providerFailureText } from './provider-failure.js'

describe('providerFailureText', () => {
  it('keeps the status and the provider sentence as they are', () => {
    expect(
      providerFailureText({
        status: 403,
        statusText: 'Forbidden',
        detail: 'model is not available in your region',
      }),
    ).toBe('403 Forbidden: model is not available in your region')
  })

  it('falls back to the SDK message when the body gave none', () => {
    expect(providerFailureText({ status: 401, message: 'unauthorized' })).toBe('401: unauthorized')
  })

  it('does not repeat a status the sentence already starts with', () => {
    expect(
      providerFailureText({
        status: 403,
        statusText: 'Forbidden',
        message: '403 Forbidden: no access',
      }),
    ).toBe('403 Forbidden: no access')
  })

  it('shows the status alone when nothing explains it', () => {
    expect(providerFailureText({ status: 502 })).toBe('502')
  })

  it('passes a plain sentence through', () => {
    expect(providerFailureText('read ECONNRESET')).toBe('read ECONNRESET')
  })

  it('keeps our own coded failures for the page to translate', () => {
    const coded = new AppError('provider.timeout', { seconds: 60 }).message

    expect(providerFailureText({ detail: coded })).toBe(coded)
  })

  it('answers a coded sentence when the provider gave nothing', () => {
    expect(errorPayload(providerFailureText({}))?.code).toBe('provider.unknown')
  })

  it('keeps a provider JSON body from reading as our coded failure', () => {
    const sdk = 'jarvisai API error (400): {"code":"invalid_request_error","message":"bad model"}'

    expect(
      providerFailureText({
        status: 400,
        statusText: 'Bad Request',
        detail: 'bad model',
        message: sdk,
      }),
    ).toBe('400 Bad Request: bad model')
    expect(errorPayload(sdk)).toBeNull()
  })
})
