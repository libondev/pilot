import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { lastProviderFailure, providerFetch } from './provider-fetch.js'

const jsonResponse = (body: unknown, status: number, statusText: string) =>
  new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('providerFetch', () => {
  it('keeps the status and the body code for the run to classify', async () => {
    vi.stubGlobal('fetch', async () =>
      jsonResponse(
        {
          error: {
            code: 'unsupported_country_region_territory',
            message: 'model is not available in your region',
          },
        },
        403,
        'Forbidden',
      ),
    )

    const controller = new AbortController()
    const response = await providerFetch('https://provider.test/chat', {
      signal: controller.signal,
    })

    // The SDK still reads the body it was given; the capture came from a clone
    expect(await response.text()).toContain('not available in your region')

    expect(lastProviderFailure(controller.signal)).toMatchObject({
      url: 'https://provider.test/chat',
      status: 403,
      statusText: 'Forbidden',
      detail: 'model is not available in your region',
    })
  })

  it('falls back to a plain body sentence when it is not JSON', async () => {
    vi.stubGlobal('fetch', async () => new Response('bad gateway', { status: 502 }))

    const controller = new AbortController()
    const response = await providerFetch('https://provider.test/chat', {
      signal: controller.signal,
    })

    await response.text()

    expect(lastProviderFailure(controller.signal)).toMatchObject({
      status: 502,
      detail: 'bad gateway',
    })
  })
})
