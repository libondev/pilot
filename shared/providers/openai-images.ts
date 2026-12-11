import type { HttpImageStrategy, ImageRequestPlan } from './http-image-api.js'
import type {
  ImageApi,
  ImageContent,
  ImageModel,
  ImagesOutputContent,
  ProviderImages,
} from '@earendil-works/pi-ai'
import { isRecord } from '../core/guards.js'
import { imageMimeTypeOf, inlineImageOf } from '../core/image-bytes.js'
import {
  buildImageUsage,
  countOf,
  createHttpImageApi,
  frameDimensionsOf,
} from './http-image-api.js'

/** Only a web address is fetched: a provider names a picture, it does not choose a local file. */
const remoteUrlPattern = /^https?:\/\//i

const mimeExtensions: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

const imageFilenameOf = (mimeType: string, index: number) =>
  `image-${index + 1}.${mimeExtensions[mimeType] ?? 'png'}`

const pixelSizeOf = (
  aspectRatio: string | undefined,
  size: string | undefined,
): string | undefined => {
  const dimensions = frameDimensionsOf(aspectRatio, size, 16)

  return dimensions ? `${dimensions.width}x${dimensions.height}` : undefined
}

type OpenaiPlanInput = {
  baseUrl: string
  modelId: string
  prompt: string
  images: readonly ImageContent[]
  headers: Record<string, string>
  size: string | undefined
}

const planGeneration = (input: OpenaiPlanInput): ImageRequestPlan => ({
  url: `${input.baseUrl}/images/generations`,
  headers: { ...input.headers, 'content-type': 'application/json' },
  hasFrame: input.size !== undefined,
  body: (withFrame) => ({
    model: input.modelId,
    prompt: input.prompt,
    n: 1,
    ...(withFrame && input.size ? { size: input.size } : {}),
  }),
})

const planEdit = (input: OpenaiPlanInput): ImageRequestPlan => ({
  url: `${input.baseUrl}/images/edits`,
  headers: input.headers,
  hasFrame: input.size !== undefined,
  body: (withFrame) => {
    const form = new FormData()

    form.append('model', input.modelId)
    form.append('prompt', input.prompt)
    form.append('n', '1')

    if (withFrame && input.size) {
      form.append('size', input.size)
    }

    // OpenAI expects `image` for a single picture and `image[]` for multi-image edits.
    const field = input.images.length > 1 ? 'image[]' : 'image'

    input.images.forEach((image, index) => {
      const bytes = Buffer.from(image.data, 'base64')
      const blob = new Blob([bytes], { type: image.mimeType })

      form.append(field, blob, imageFilenameOf(image.mimeType, index))
    })

    return form
  },
})

const usageOf = (raw: Record<string, unknown>, model: ImageModel<ImageApi>) => {
  const input = countOf(raw.input_tokens) ?? 0
  const output = countOf(raw.output_tokens) ?? 0

  return buildImageUsage(model, {
    input,
    output,
    totalTokens: countOf(raw.total_tokens) ?? input + output,
    // An image model's whole output is the picture, so its own rate prices all of it
    ...(output > 0 ? { imageOutput: output } : {}),
  })
}

const openaiImageStrategy: HttpImageStrategy = {
  plan: (model, context, options) => {
    const prompt = context.input
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim()

    if (!prompt) {
      return { errorMessage: 'There is no prompt to draw.' }
    }

    const images = context.input.flatMap((block) => (block.type === 'image' ? [block] : []))
    const planInput: OpenaiPlanInput = {
      baseUrl: model.baseUrl.replace(/\/+$/, ''),
      modelId: model.id,
      prompt,
      images,
      headers: {
        ...model.headers,
        ...options?.headers,
        ...(options?.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
      },
      size: pixelSizeOf(options?.aspectRatio, options?.size),
    }

    return images.length > 0 ? planEdit(planInput) : planGeneration(planInput)
  },
  frameRefused: (message) => /size|dimension|resolution/i.test(message),
  parse: async (body, model, { fetch: call, signal }) => {
    const output: ImagesOutputContent[] = []
    const items = isRecord(body) && Array.isArray(body.data) ? body.data : []

    for (const item of items) {
      const inline = isRecord(item) ? inlineImageOf(item.b64_json) : undefined
      const url = isRecord(item) ? item.url : undefined

      if (inline) {
        output.push({
          type: 'image',
          data: inline.data,
          mimeType: inline.mimeType?.startsWith('image/')
            ? inline.mimeType
            : imageMimeTypeOf(inline.data),
        })
        continue
      }

      if (typeof url === 'string' && remoteUrlPattern.test(url)) {
        const picture = await call(url, signal ? { signal } : {})

        if (picture.ok) {
          const bytes = Buffer.from(await picture.arrayBuffer()).toString('base64')
          const declared = picture.headers.get('content-type')?.split(';')[0]?.trim()

          output.push({
            type: 'image',
            data: bytes,
            mimeType: declared?.startsWith('image/') ? declared : imageMimeTypeOf(bytes),
          })
        }
      }
    }

    if (output.length === 0) {
      return { ok: false, errorMessage: 'The provider returned no picture.' }
    }

    const usage = isRecord(body) && isRecord(body.usage) ? usageOf(body.usage, model) : undefined
    const responseId = isRecord(body) && typeof body.id === 'string' ? body.id : undefined

    return {
      ok: true,
      output,
      ...(usage ? { usage } : {}),
      ...(responseId ? { responseId } : {}),
    }
  },
}

/**
 * OpenAI's image API — `POST {baseUrl}/images/generations` for text-to-image and multipart
 * `POST {baseUrl}/images/edits` when reference images are supplied. Either answer shape is read:
 * base64 inline or a URL fetched here.
 */
export const openaiImagesApi = (): ProviderImages => createHttpImageApi(openaiImageStrategy)
