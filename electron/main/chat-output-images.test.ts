import { describe, expect, it, vi } from 'vite-plus/test'
import { maxChatImageBytes } from '../../shared/chat/chat.js'
import {
  createOutputImageCollector,
  fetchOutputImage,
  outputImagesOf,
} from './chat-output-images.js'

const png = 'iVBORw0KGgoAAAANSUhEUg'
const webp = 'UklGRiIAAABXRUJQVlA4'

describe('outputImagesOf', () => {
  it('reads inline bytes beside a completions delta', () => {
    const found = outputImagesOf({
      choices: [{ delta: { images: [{ b64_json: png }] } }],
    })

    expect(found).toEqual({ images: [{ data: png, mimeType: 'image/png' }], urls: [] })
  })

  it('reads a data URI in either field', () => {
    const found = outputImagesOf({
      choices: [{ delta: { images: [{ image_url: `data:image/webp;base64,${webp}` }] } }],
    })

    expect(found).toEqual({ images: [{ data: webp, mimeType: 'image/webp' }], urls: [] })
  })

  it('hands a remote link back for the run to fetch', () => {
    const found = outputImagesOf({
      choices: [{ delta: { images: [{ image_url: { url: 'https://cdn.example/a.png' } }] } }],
    })

    expect(found).toEqual({ images: [], urls: ['https://cdn.example/a.png'] })
  })

  it('reads a Responses image call, inline or linked', () => {
    const inline = outputImagesOf({
      type: 'response.output_item.done',
      item: { type: 'image_generation_call', result: png },
    })
    const linked = outputImagesOf({
      type: 'response.output_item.done',
      item: { type: 'image_generation_call', url: 'https://cdn.example/b.png' },
    })

    expect(inline.images).toEqual([{ data: png, mimeType: 'image/png' }])
    expect(linked.urls).toEqual(['https://cdn.example/b.png'])
  })

  it('reads Gemini candidate inlineData images while skipping thought parts', () => {
    const found = outputImagesOf({
      candidates: [
        {
          content: {
            parts: [
              { thought: true, inlineData: { mimeType: 'image/webp', data: webp } },
              { inlineData: { mimeType: 'image/png', data: png } },
            ],
          },
        },
      ],
    })

    expect(found).toEqual({ images: [{ data: png, mimeType: 'image/png' }], urls: [] })
  })
})

const link = (url: string) => ({
  choices: [{ delta: { images: [{ image_url: { url } }] } }],
})

describe('createOutputImageCollector', () => {
  it('keeps stream order when links land out of order', async () => {
    const pending = new Map<string, (response: Response) => void>()
    const fetch = ((input: string) =>
      new Promise<Response>((resolve) => {
        pending.set(input, resolve)
      })) as typeof globalThis.fetch
    const collector = createOutputImageCollector({ fetch })

    collector.collect(link('https://a.test/one.webp'))
    collector.collect(link('https://b.test/two.webp'))

    pending.get('https://b.test/two.webp')?.(
      new Response('second', { headers: { 'content-type': 'image/webp' } }),
    )
    pending.get('https://a.test/one.webp')?.(
      new Response('first', { headers: { 'content-type': 'image/webp' } }),
    )

    const kept: string[] = []
    await collector.append((image) => {
      kept.push(Buffer.from(image.data, 'base64').toString())
    })

    expect(kept).toEqual(['first', 'second'])
  })

  it('does not keep a link dropped before it lands', async () => {
    let land: (response: Response) => void = () => {}
    const fetch: typeof globalThis.fetch = () =>
      new Promise<Response>((resolve) => {
        land = resolve
      })
    const collector = createOutputImageCollector({ fetch })

    collector.collect(link('https://a.test/one.png'))
    collector.dropPending()
    land(new Response('late', { headers: { 'content-type': 'image/png' } }))

    const kept: unknown[] = []
    await collector.append((image) => {
      kept.push(image)
    })

    expect(kept).toEqual([])
  })

  it('counts the pictures over the reply budget', async () => {
    const collector = createOutputImageCollector()
    const images = Array.from({ length: 9 }, (_, index) => ({
      b64_json: Buffer.from(`picture-${index}`).toString('base64'),
    }))

    collector.collect({ choices: [{ delta: { images } }] })

    const kept: unknown[] = []
    await collector.append((image) => {
      kept.push(image)
    })

    expect(kept).toHaveLength(8)
    expect(collector.dropped).toBe(1)
  })
})

describe('fetchOutputImage', () => {
  it('downloads the bytes and keeps the type the response declares', async () => {
    const fetch = vi.fn(
      async () =>
        new Response('picture', {
          status: 200,
          headers: { 'content-type': 'image/webp' },
        }),
    )

    const image = await fetchOutputImage('https://cdn.example/a.webp', { fetch })

    expect(image).toEqual({
      data: Buffer.from('picture').toString('base64'),
      mimeType: 'image/webp',
    })
  })

  it('does not fetch a scheme that is not a web address', async () => {
    const fetch = vi.fn()

    await expect(fetchOutputImage('file:///etc/passwd', { fetch })).resolves.toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stops a body with no declared length once it passes the cap', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(maxChatImageBytes + 1))
        controller.close()
      },
    })
    const fetch = async () => new Response(body, { headers: { 'content-type': 'image/png' } })

    await expect(
      fetchOutputImage('https://cdn.example/huge.png', {
        fetch: fetch as typeof globalThis.fetch,
      }),
    ).resolves.toBeUndefined()
  })
})
