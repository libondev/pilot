import type { ImageApi, ImageModel } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { keylessApiKeyPlaceholder } from './model-provider-schema.js'
import { sdWebuiImagesApi } from './sd-webui-images.js'

const model = (id = 'sd_xl_base_1.0.safetensors', baseUrl = 'http://127.0.0.1:7860') =>
  ({
    id,
    name: id,
    type: 'image',
    api: 'sd-webui',
    provider: 'sd-local',
    baseUrl,
    input: ['text', 'image'],
    output: ['image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }) as unknown as ImageModel<ImageApi>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

describe('sdWebuiImagesApi', () => {
  it('posts txt2img with dimensions snapped to 64 and checkpoint override', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const data = 'iVBORw0KGgoAAAANSUhEUg'
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, init })

      return json({ images: [data] })
    }

    const result = await sdWebuiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a cabin in snow' }] },
      {
        apiKey: keylessApiKeyPlaceholder,
        aspectRatio: '16:9',
        fetch: fetch as typeof globalThis.fetch,
      },
    )
    const [first] = calls
    const headers = first?.init?.headers as Record<string, string>
    const payload = JSON.parse(first?.init?.body as string)

    expect(first?.url).toBe('http://127.0.0.1:7860/sdapi/v1/txt2img')
    expect(headers.authorization).toBeUndefined()
    expect(payload).toEqual({
      prompt: 'a cabin in snow',
      batch_size: 1,
      n_iter: 1,
      override_settings: { sd_model_checkpoint: 'sd_xl_base_1.0.safetensors' },
      width: 1344,
      height: 768,
    })
    expect(result.stopReason).toBe('stop')
    expect(result.output).toEqual([{ type: 'image', data, mimeType: 'image/png' }])
  })

  it('posts img2img with init_images when reference images are supplied', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const ref = '/9j/4AAQSkZJRg'
    const out = 'UklGRiIAAABXRUJQVlA4'
    const fetch = async (url: string, init?: RequestInit) => {
      calls.push({ url, init })

      return json({ images: [out] })
    }

    const result = await sdWebuiImagesApi().generateImages(
      model('default', 'http://127.0.0.1:7860/sdapi/v1/'),
      {
        input: [
          { type: 'text', text: 'oil painting' },
          { type: 'image', data: ref, mimeType: 'image/jpeg' },
        ],
      },
      { apiKey: 'real-token', fetch: fetch as typeof globalThis.fetch },
    )
    const [first] = calls
    const headers = first?.init?.headers as Record<string, string>
    const payload = JSON.parse(first?.init?.body as string)

    expect(first?.url).toBe('http://127.0.0.1:7860/sdapi/v1/img2img')
    expect(headers.authorization).toBe('Bearer real-token')
    expect(payload).toEqual({
      prompt: 'oil painting',
      batch_size: 1,
      n_iter: 1,
      init_images: [`data:image/jpeg;base64,${ref}`],
    })
    expect(result.output).toEqual([{ type: 'image', data: out, mimeType: 'image/webp' }])
  })

  it('retries without width and height when the server rejects the requested dimensions', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetch = async (_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
      bodies.push(body)

      return 'width' in body
        ? json({ detail: 'Invalid width or height' }, 422)
        : json({ images: ['iVBORw0KGgoAAAANSUhEUg'] })
    }

    const result = await sdWebuiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a mountain' }] },
      { size: '2K', fetch: fetch as typeof globalThis.fetch },
    )

    expect(result.stopReason).toBe('stop')
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toMatchObject({ width: 2048, height: 2048 })
    expect(bodies[1]).not.toHaveProperty('width')
    expect(bodies[1]).not.toHaveProperty('height')
  })

  it('surfaces FastAPI error details cleanly', async () => {
    const fetch = async () => json({ detail: 'Model checkpoint not loaded' }, 500)

    const result = await sdWebuiImagesApi().generateImages(
      model(),
      { input: [{ type: 'text', text: 'a mountain' }] },
      { fetch: fetch as typeof globalThis.fetch },
    )

    expect(result.stopReason).toBe('error')
    expect(result.errorMessage).toBe('Model checkpoint not loaded')
  })
})
