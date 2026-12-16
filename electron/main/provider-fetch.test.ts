import type { ChatRetryNotice } from '../../shared/chat/chat.js'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { providerMaxAttempts } from '../../shared/providers/model-runtime.js'
import { lastProviderFailure, providerFetch, watchProviderAttempts } from './provider-fetch.js'

const jsonResponse = (body: unknown, status: number, statusText: string) =>
  new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  })

/** What undici throws when the name never resolved: the reason only exists under `cause`. */
const notFound = () =>
  Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND provider.test'), { code: 'ENOTFOUND' }),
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

  it('bounds an error body that never finishes', async () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"error":"stalled"'))
      },
    })

    vi.stubGlobal('fetch', async () => new Response(stalled, { status: 404 }))

    const controller = new AbortController()
    const response = await providerFetch('https://provider.test/chat', {
      signal: controller.signal,
    })

    expect(response.status).toBe(404)
    expect(lastProviderFailure(controller.signal)).toMatchObject({
      status: 404,
      detail: '{"error":"stalled"',
    })
  }, 10_000)

  it('rejects with the abort when stopped while reading an error body', async () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"error":'))
      },
    })

    vi.stubGlobal('fetch', async () => new Response(stalled, { status: 404 }))

    const controller = new AbortController()
    const stopped = providerFetch('https://provider.test/chat', { signal: controller.signal })

    setTimeout(() => controller.abort(), 100)

    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('counts the tries of one request and clears them once one answers', async () => {
    let tries = 0

    vi.stubGlobal('fetch', async () => {
      tries += 1

      if (tries === 1) {
        throw notFound()
      }

      return new Response('{}', { status: 200 })
    })

    const controller = new AbortController()
    const seen: (ChatRetryNotice | undefined)[] = []

    watchProviderAttempts(controller.signal, (retrying) => seen.push(retrying))

    // What the SDK does with a failed try: send the same request again on the run's signal
    await expect(
      providerFetch('https://provider.test/chat', { signal: controller.signal }),
    ).rejects.toThrow('fetch failed')
    await providerFetch('https://provider.test/chat', { signal: controller.signal })

    expect(seen).toEqual([{ attempt: 2, attempts: providerMaxAttempts }, undefined])

    // A later round of the same run starts at one again, so it never reads as a retry
    await providerFetch('https://provider.test/chat', { signal: controller.signal })

    expect(seen).toHaveLength(2)
  })
})
