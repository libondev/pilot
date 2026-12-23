import type { ImageApi, ImageModel } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { googleImagesApi } from './google-images.js'
import { setModelThinkingMeta } from './thinking-meta.js'

const model = (
  id = 'gemini-2.5-flash-image',
  baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
) =>
  ({
    id,
    name: 'Gemini Image',
    type: 'image',
    api: 'google-images',
    provider: 'google',
    baseUrl,
    input: ['text', 'image'],
    output: ['text', 'image'],
    cost: { input: 1, output: 10, cacheRead: 0, cacheWrite: 0 },
  }) as unknown as ImageModel<ImageApi>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

describe('googleImagesApi', () => {
  it('reports aborted when the signal stops the response body', async () => {
    const controller = new AbortController()
    const fetch = async (_url: string, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          const fail = () =>
            stream.error(new DOMException('The operation was aborted.', 'AbortError'))

          if (init?.signal?.aborted) {
            fail()
            return
          }

          stream.enqueue(new TextEncoder().encode('{'))
          init?.signal?.addEventListener('abort', fail, { once: true })
        },
      })

      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const pending = googleImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', signal: controller.signal, fetch: fetch as typeof globalThis.fetch },
    )

    controller.abort()

    expect((await pending).stopReason).toBe('aborted')
  })

  it('posts to :generateContent with x-goog-api-key and reads inline images and usage', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const png = 'iVBORw0KGgoAAAANSUhEUg'
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, init })

      return json({
        responseId: 'resp-1',
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              role: 'model',
              parts: [
                { thought: true, text: 'drafting composition' },
                {
                  thought: true,
                  inlineData: { mimeType: 'image/png', data: 'UklGRiIAAABXRUJQVlA4' },
                },
                { text: 'Here is your cat.' },
                { inlineData: { mimeType: 'image/png', data: png } },
              ],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 12,
          candidatesTokenCount: 1290,
          thoughtsTokenCount: 100,
          totalTokenCount: 1402,
          candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1290 }],
        },
      })
    }

    const result = await googleImagesApi().generateImages(
      model('models/gemini-2.5-flash-image'),
      { input: [{ type: 'text', text: 'a cat' }] },
      {
        apiKey: 'secret',
        aspectRatio: '16:9',
        size: '2k',
        fetch: fetch as typeof globalThis.fetch,
      },
    )
    const [first] = calls

    expect(first?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent',
    )
    expect((first?.init?.headers as Record<string, string> | undefined)?.['x-goog-api-key']).toBe(
      'secret',
    )
    expect(JSON.parse(first?.init?.body as string)).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'a cat' }] }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: { aspectRatio: '16:9', imageSize: '2K' },
      },
    })
    expect(result.stopReason).toBe('stop')
    expect(result.output).toEqual([
      { type: 'text', text: 'Here is your cat.' },
      { type: 'image', data: png, mimeType: 'image/png' },
    ])
    expect(result.usage?.input).toBe(12)
    expect(result.usage?.output).toBe(1390)
    expect(result.usage?.imageOutput).toBe(1290)
    expect(result.responseId).toBe('resp-1')
  })

  it('retries without imageConfig when the model rejects imageConfig fields', async () => {
    const bodies: unknown[] = []
    const webp = 'UklGRiIAAABXRUJQVlA4'
    const fetch = async (_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) ?? '{}') as {
        generationConfig?: { imageConfig?: unknown }
      }
      bodies.push(body)

      return body.generationConfig?.imageConfig
        ? json({ error: { message: 'Unknown name "imageSize" in imageConfig' } }, 400)
        : json({
            candidates: [
              {
                content: {
                  parts: [{ inline_data: { mime_type: 'image/webp', data: webp } }],
                },
              },
            ],
          })
    }

    const result = await googleImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      {
        apiKey: 'secret',
        aspectRatio: '16:9',
        size: '2K',
        fetch: fetch as typeof globalThis.fetch,
      },
    )

    expect(result.stopReason).toBe('stop')
    expect(bodies).toHaveLength(2)
    expect(
      (bodies[1] as { generationConfig?: { imageConfig?: unknown } }).generationConfig,
    ).not.toHaveProperty('imageConfig')
    expect(result.output).toEqual([{ type: 'image', data: webp, mimeType: 'image/webp' }])
  })

  it('surfaces promptFeedback blocks and HTTP errors cleanly', async () => {
    const blocked = await googleImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'blocked' }] },
      {
        apiKey: 'secret',
        fetch: (async () =>
          json({ promptFeedback: { blockReason: 'SAFETY' } })) as typeof globalThis.fetch,
      },
    )

    expect(blocked.stopReason).toBe('error')
    expect(blocked.errorMessage).toContain('SAFETY')

    const failed = await googleImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      {
        apiKey: 'secret',
        fetch: (async () =>
          json({ error: { message: 'API key not valid' } }, 403)) as typeof globalThis.fetch,
      },
    )

    expect(failed.stopReason).toBe('error')
    expect(failed.errorMessage).toBe('API key not valid')
  })

  it('sends generationConfig.thinkingConfig from the model thinking default', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetch = async (_url: string, init?: RequestInit) => {
      bodies.push(
        JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>,
      )

      return json({
        candidates: [
          {
            content: {
              parts: [{ inline_data: { mime_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg' } }],
            },
          },
        ],
      })
    }
    const budgetModel = model()

    setModelThinkingMeta(budgetModel, {
      levels: ['off', 'low', 'high'],
      defaultLevel: 'high',
    })

    const result = await googleImagesApi().generateImages(
      budgetModel,
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', fetch: fetch as typeof globalThis.fetch },
    )

    expect(result.stopReason).toBe('stop')
    expect(
      (bodies[0] as { generationConfig?: { thinkingConfig?: unknown } }).generationConfig
        ?.thinkingConfig,
    ).toEqual({ thinkingBudget: 24576 })

    const levelModel = model('gemini-3-pro-image-preview')

    setModelThinkingMeta(levelModel, { levels: ['off', 'low', 'high'], defaultLevel: 'high' })

    await googleImagesApi().generateImages(
      levelModel,
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', fetch: fetch as typeof globalThis.fetch },
    )

    expect(
      (bodies[1] as { generationConfig?: { thinkingConfig?: unknown } }).generationConfig
        ?.thinkingConfig,
    ).toEqual({ thinkingLevel: 'HIGH' })
  })
})
