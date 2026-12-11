import type { HttpImageStrategy } from './http-image-api.js'
import type { ImagesOutputContent, ProviderImages } from '@earendil-works/pi-ai'
import { isRecord } from '../core/guards.js'
import { imageMimeTypeOf, inlineImageOf } from '../core/image-bytes.js'
import { createHttpImageApi, frameDimensionsOf, hasHeader } from './http-image-api.js'
import { keylessApiKeyPlaceholder } from './model-provider-schema.js'

const sdWebuiImageStrategy: HttpImageStrategy = {
  plan: (model, context, options) => {
    const prompt = context.input
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim()

    if (!prompt) {
      return { errorMessage: 'There is no prompt to draw.' }
    }

    const images = context.input.flatMap((block) => (block.type === 'image' ? [block] : []))
    const dimensions = frameDimensionsOf(options?.aspectRatio, options?.size, 64)
    const root = model.baseUrl.replace(/\/+$/, '').replace(/\/sdapi\/v1$/i, '')
    const headers: Record<string, string> = {
      ...model.headers,
      ...options?.headers,
      'content-type': 'application/json',
    }

    if (
      options?.apiKey &&
      options.apiKey !== keylessApiKeyPlaceholder &&
      !hasHeader(headers, 'authorization')
    ) {
      headers.authorization = `Bearer ${options.apiKey}`
    }

    const checkpoint = model.id.trim()
    const overrideSettings =
      checkpoint && checkpoint.toLowerCase() !== 'default'
        ? { override_settings: { sd_model_checkpoint: checkpoint } }
        : {}

    return {
      url: `${root}/sdapi/v1/${images.length > 0 ? 'img2img' : 'txt2img'}`,
      headers,
      hasFrame: dimensions !== undefined,
      body: (withFrame) => ({
        prompt,
        batch_size: 1,
        n_iter: 1,
        ...overrideSettings,
        ...(images.length > 0
          ? { init_images: images.map((image) => `data:${image.mimeType};base64,${image.data}`) }
          : {}),
        ...(withFrame && dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
      }),
    }
  },
  frameRefused: (message) => /width|height|size|dimension|resolution/i.test(message),
  parse: (body) => {
    const output: ImagesOutputContent[] = []
    const items = isRecord(body) && Array.isArray(body.images) ? body.images : []

    for (const item of items) {
      const inline = inlineImageOf(item)

      if (!inline) {
        continue
      }

      output.push({
        type: 'image',
        data: inline.data,
        mimeType: inline.mimeType?.startsWith('image/')
          ? inline.mimeType
          : imageMimeTypeOf(inline.data),
      })
    }

    if (output.length === 0) {
      return { ok: false, errorMessage: 'The provider returned no picture.' }
    }

    return { ok: true, output }
  },
}

/**
 * Stable Diffusion WebUI / Forge API — `POST {baseUrl}/sdapi/v1/txt2img` for text-to-image and
 * `POST {baseUrl}/sdapi/v1/img2img` when reference images are supplied.
 */
export const sdWebuiImagesApi = (): ProviderImages => createHttpImageApi(sdWebuiImageStrategy)
