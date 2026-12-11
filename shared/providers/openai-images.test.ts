import type { ImageApi, ImageModel } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { openaiImagesApi } from './openai-images.js'

const model = (baseUrl = 'https://opencode.ai/inference/openai/v1') =>
  ({
    id: 'image-model',
    name: 'Image Model',
    type: 'image',
    api: 'openai-images',
    provider: 'zen',
    baseUrl,
    input: ['text'],
    output: ['image'],
    cost: { input: 1, output: 10, cacheRead: 0, cacheWrite: 0 },
  }) as unknown as ImageModel<ImageApi>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

describe('openaiImagesApi', () => {
  it('posts the prompt to the images endpoint and reads inline base64', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const data = Buffer.from('picture').toString('base64')
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, init })

      return json({
        id: 'generation-1',
        data: [{ b64_json: data }],
        usage: { input_tokens: 3, output_tokens: 7, total_tokens: 10 },
      })
    }

    const result = await openaiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', fetch: fetch as typeof globalThis.fetch },
    )
    const [first] = calls

    expect(first?.url).toBe('https://opencode.ai/inference/openai/v1/images/generations')
    expect(JSON.parse(first?.init?.body as string)).toMatchObject({
      model: 'image-model',
      prompt: 'a cat',
    })
    expect((first?.init?.headers as Record<string, string> | undefined)?.authorization).toBe(
      'Bearer secret',
    )
    expect(result.stopReason).toBe('stop')
    expect(result.output[0]).toEqual({ type: 'image', data, mimeType: 'image/png' })
    expect(result.usage?.imageOutput).toBe(7)
    expect(result.responseId).toBe('generation-1')
  })

  it('reads a data URI or wrapped bytes as the same inline picture', async () => {
    const data = 'UklGRiIAAABXRUJQVlA4'
    const fetch = async () =>
      json({ data: [{ b64_json: `data:image/webp;base64,${data.slice(0, 4)}\n${data.slice(4)}` }] })

    const result = await openaiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', fetch: fetch as typeof globalThis.fetch },
    )

    expect(result.output[0]).toEqual({ type: 'image', data, mimeType: 'image/webp' })
  })

  it('downloads the picture when the answer carries a URL', async () => {
    const data = Buffer.from('picture').toString('base64')
    const fetch = async (url: string) =>
      url.endsWith('/images/generations')
        ? json({ data: [{ url: 'https://cdn.example/cat.webp' }] })
        : new Response(Buffer.from('picture'), {
            status: 200,
            headers: { 'content-type': 'image/webp' },
          })

    const result = await openaiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', fetch: fetch as typeof globalThis.fetch },
    )

    expect(result.output[0]).toEqual({ type: 'image', data, mimeType: 'image/webp' })
  })

  it('turns the requested aspect ratio into the pixel size the endpoint takes', async () => {
    const bodies: unknown[] = []
    const fetch = async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse((init?.body as string) ?? '{}'))

      return json({ data: [{ b64_json: Buffer.from('picture').toString('base64') }] })
    }

    for (const aspectRatio of ['4:3', '16:9', '1:1', '9:16']) {
      await openaiImagesApi().generateImages(
        model(),
        { input: [{ type: 'text', text: 'a cat' }] },
        { apiKey: 'secret', aspectRatio, fetch: fetch as typeof globalThis.fetch },
      )
    }

    expect(bodies.map((body) => (body as { size?: string }).size)).toEqual([
      '1184x880',
      '1360x768',
      '1024x1024',
      '768x1360',
    ])
  })

  it('draws at the provider default when the endpoint refuses the requested frame', async () => {
    const bodies: unknown[] = []
    const fetch = async (_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) ?? '{}')
      bodies.push(body)

      return 'size' in body
        ? json({ error: { message: "Invalid value for 'size'." } }, 400)
        : json({ data: [{ b64_json: 'UklGRiIAAABXRUJQVlA4' }] })
    }

    const result = await openaiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', aspectRatio: '16:9', fetch: fetch as typeof globalThis.fetch },
    )

    expect(result.stopReason).toBe('stop')
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).not.toHaveProperty('size')
  })

  it('reads size as a resolution tier, not as pixels', async () => {
    let body: unknown
    const fetch = async (_url: string, init?: RequestInit) => {
      body = JSON.parse((init?.body as string) ?? '{}')

      return json({ data: [{ b64_json: 'UklGRiIAAABXRUJQVlA4' }] })
    }

    await openaiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      {
        apiKey: 'secret',
        aspectRatio: '16:9',
        size: '2K',
        fetch: fetch as typeof globalThis.fetch,
      },
    )

    expect(body).toMatchObject({ size: '2736x1536' })
  })

  it('reads a tier without a frame as a square at that tier', async () => {
    let body: unknown
    const fetch = async (_url: string, init?: RequestInit) => {
      body = JSON.parse((init?.body as string) ?? '{}')

      return json({ data: [{ b64_json: 'UklGRiIAAABXRUJQVlA4' }] })
    }

    await openaiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', size: '2K', fetch: fetch as typeof globalThis.fetch },
    )

    expect(body).toMatchObject({ size: '2048x2048' })
  })

  it('leaves the size out when the ratio cannot be read', async () => {
    let body: unknown
    const fetch = async (_url: string, init?: RequestInit) => {
      body = JSON.parse((init?.body as string) ?? '{}')

      return json({ data: [{ b64_json: Buffer.from('picture').toString('base64') }] })
    }

    await openaiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', aspectRatio: 'wide', fetch: fetch as typeof globalThis.fetch },
    )

    expect(body).not.toHaveProperty('size')
  })

  it('turns a refused request into a readable error instead of throwing', async () => {
    const fetch = async () => json({ error: { message: 'A credential is required' } }, 401)

    const result = await openaiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cat' }] },
      { apiKey: 'secret', fetch: fetch as typeof globalThis.fetch },
    )

    expect(result.stopReason).toBe('error')
    expect(result.errorMessage).toBe('A credential is required')
  })

  it('posts multipart FormData to /images/edits when a reference image is supplied', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const refData = Buffer.from('source-png').toString('base64')
    const outData = Buffer.from('edited-png').toString('base64')
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, init })

      return json({ data: [{ b64_json: outData }] })
    }

    const result = await openaiImagesApi().generateImages(
      model(),
      {
        input: [
          { type: 'text', text: 'make it watercolor' },
          { type: 'image', data: refData, mimeType: 'image/png' },
        ],
      },
      { apiKey: 'secret', aspectRatio: '16:9', fetch: fetch as typeof globalThis.fetch },
    )
    const [first] = calls
    const form = first?.init?.body as FormData
    const headers = first?.init?.headers as Record<string, string>

    expect(first?.url).toBe('https://opencode.ai/inference/openai/v1/images/edits')
    expect(headers['content-type']).toBeUndefined()
    expect(headers.authorization).toBe('Bearer secret')
    expect(form).toBeInstanceOf(FormData)
    expect(form.get('model')).toBe('image-model')
    expect(form.get('prompt')).toBe('make it watercolor')
    expect(form.get('size')).toBe('1360x768')
    expect(form.getAll('image')).toHaveLength(1)
    expect(result.stopReason).toBe('stop')
    expect(result.output[0]).toEqual({ type: 'image', data: outData, mimeType: 'image/png' })
  })

  it('uses image[] for multiple reference images and retries edits without size when refused', async () => {
    const calls: FormData[] = []
    const fetch = async (_url: string, init?: RequestInit) => {
      const form = init?.body as FormData
      calls.push(form)

      return form.has('size')
        ? json({ error: { message: 'Unsupported size for edits' } }, 400)
        : json({ data: [{ b64_json: Buffer.from('merged').toString('base64') }] })
    }

    const result = await openaiImagesApi().generateImages(
      model(),
      {
        input: [
          { type: 'text', text: 'combine both scenes' },
          { type: 'image', data: Buffer.from('one').toString('base64'), mimeType: 'image/png' },
          { type: 'image', data: Buffer.from('two').toString('base64'), mimeType: 'image/jpeg' },
        ],
      },
      { apiKey: 'secret', size: '2K', fetch: fetch as typeof globalThis.fetch },
    )

    expect(result.stopReason).toBe('stop')
    expect(calls).toHaveLength(2)
    expect(calls[0]?.getAll('image[]')).toHaveLength(2)
    expect(calls[0]?.get('size')).toBe('2048x2048')
    expect(calls[1]?.has('size')).toBe(false)
    expect(calls[1]?.getAll('image[]')).toHaveLength(2)
  })
})
