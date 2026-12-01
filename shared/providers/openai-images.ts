import type {
  AssistantImages,
  ImageApi,
  ImageModel,
  ImagesOutputContent,
  ProviderImages,
  Usage,
} from '@earendil-works/pi-ai'
import { calculateCost } from '@earendil-works/pi-ai'
import { isRecord } from '../core/guards.js'
import { imageMimeTypeOf, inlineImageOf } from '../core/image-bytes.js'

const countOf = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

/** Only a web address is fetched: a provider names a picture, it does not choose a local file. */
const remoteUrlPattern = /^https?:\/\//i

const errorMessageOf = (body: unknown, status: number) => {
  if (isRecord(body)) {
    if (isRecord(body.error) && typeof body.error.message === 'string') {
      return body.error.message
    }

    if (typeof body.message === 'string') {
      return body.message
    }

    if (typeof body.detail === 'string') {
      return body.detail
    }
  }

  return `The provider answered HTTP ${status}.`
}

/** An endpoint that only draws the sizes it names refuses a ratio-derived frame; its default still draws. */
const frameRefused = (body: unknown) => /size|dimension|resolution/i.test(errorMessageOf(body, 400))

/**
 * The resolution tier as pixels, because OpenAI Images takes `size` as dimensions and never a tier.
 * The tier names the frame's area (1K is 1024²), so a wider frame keeps the same pixel count.
 */
const tierPixelsOf = (size: string | undefined): number => {
  const match = /^(\d+(?:\.\d+)?)\s*[kK]$/.exec(size?.trim() ?? '')
  const factor = match ? Math.min(8, Math.max(0.25, Number(match[1]))) : 1

  return (1024 * factor) ** 2
}

type SizedImageModel = ImageModel<ImageApi> & { imageSizes?: readonly string[] }

/** The closest declared size, by ratio first and by area to the requested tier second. */
const closestSizeOf = (
  sizes: readonly string[],
  ratio: number,
  pixels: number,
): string | undefined => {
  const candidates = sizes.flatMap((value) => {
    const match = /^(\d+)x(\d+)$/.exec(value.trim().toLowerCase())
    const width = Number(match?.[1])
    const height = Number(match?.[2])

    return match && width > 0 && height > 0 ? [{ value: match[0], width, height }] : []
  })

  return candidates
    .map((candidate) => ({
      value: candidate.value,
      ratioDistance: Math.abs(Math.log(candidate.width / candidate.height / ratio)),
      areaDistance: Math.abs(Math.log((candidate.width * candidate.height) / pixels)),
    }))
    .sort((a, b) => a.ratioDistance - b.ratioDistance || a.areaDistance - b.areaDistance)[0]?.value
}

/**
 * The requested frame as pixels: `size` picks the tier and `aspectRatio` the edges. A model that
 * declares its sizes gets the closest one; otherwise edges snap to 16, which gpt-image-2 and later
 * require, and a ratio past 3:1 is pulled back to the widest they draw. An unreadable ratio is left
 * out unless a tier was named, which then draws a square at that tier.
 */
const pixelSizeOf = (
  aspectRatio: string | undefined,
  size: string | undefined,
  imageSizes: readonly string[] | undefined,
): string | undefined => {
  const match = /^(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)$/i.exec(aspectRatio?.trim() ?? '')
  const ratio = match ? Number(match[1]) / Number(match[2]) : 1
  const readable = Boolean(match) && Number.isFinite(ratio) && ratio > 0
  const pixels = tierPixelsOf(size)
  const edge = (span: number) => Math.max(16, Math.round(Math.sqrt(span) / 16) * 16)

  if (imageSizes?.length && (readable || size)) {
    const snapped = closestSizeOf(imageSizes, readable ? ratio : 1, pixels)

    if (snapped) {
      return snapped
    }
  }

  // A tier without a frame is a square at that tier; no tier and no readable frame leaves `size` out
  if (!readable) {
    return size ? `${edge(pixels)}x${edge(pixels)}` : undefined
  }

  const clamped = Math.min(3, Math.max(1 / 3, ratio))

  return `${edge(pixels * clamped)}x${edge(pixels / clamped)}`
}

const usageOf = (raw: Record<string, unknown>, model: ImageModel<ImageApi>): Usage | undefined => {
  const input = countOf(raw.input_tokens) ?? 0
  const output = countOf(raw.output_tokens) ?? 0
  const total = countOf(raw.total_tokens) ?? input + output

  if (input === 0 && output === 0 && total === 0) {
    return undefined
  }

  const usage: Usage = {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    // An image model's whole output is the picture, so its own rate prices all of it
    ...(output > 0 ? { imageOutput: output } : {}),
    totalTokens: total,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }

  calculateCost(model, usage)

  return usage
}

/**
 * OpenAI's image API — `POST {baseUrl}/images/generations` — which most gateways expose for their
 * image models. Either answer shape is read: base64 inline or a URL fetched here.
 */
export const openaiImagesApi = (): ProviderImages => ({
  generateImages: async (model, context, options): Promise<AssistantImages> => {
    const result: AssistantImages = {
      api: model.api,
      provider: model.provider,
      model: model.id,
      output: [],
      stopReason: 'stop',
      timestamp: Date.now(),
    }
    const prompt = context.input
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim()
    const call = options?.fetch ?? fetch

    if (!prompt) {
      return { ...result, stopReason: 'error', errorMessage: 'There is no prompt to draw.' }
    }

    const size = pixelSizeOf(
      options?.aspectRatio,
      options?.size,
      (model as SizedImageModel).imageSizes,
    )
    const url = `${model.baseUrl.replace(/\/+$/, '')}/images/generations`
    const headers = {
      ...model.headers,
      ...options?.headers,
      'content-type': 'application/json',
      ...(options?.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
    }
    const send = async (withSize: boolean) => {
      const initial = { model: model.id, prompt, n: 1, ...(withSize && size ? { size } : {}) }
      const payload = (await options?.onPayload?.(initial, model)) ?? initial

      return call(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        ...(options?.signal ? { signal: options.signal } : {}),
      })
    }

    try {
      let response = await send(size !== undefined)
      let body: unknown = await response.json().catch(() => undefined)

      if (
        !response.ok &&
        size &&
        (response.status === 400 || response.status === 422) &&
        frameRefused(body)
      ) {
        response = await send(false)
        body = await response.json().catch(() => undefined)
      }

      if (!response.ok) {
        return {
          ...result,
          stopReason: 'error',
          errorMessage: errorMessageOf(body, response.status),
        }
      }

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
          const picture = await call(url, options?.signal ? { signal: options.signal } : {})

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
        return { ...result, stopReason: 'error', errorMessage: 'The provider returned no picture.' }
      }

      const usage = isRecord(body) && isRecord(body.usage) ? usageOf(body.usage, model) : undefined
      const responseId = isRecord(body) && typeof body.id === 'string' ? body.id : undefined

      return {
        ...result,
        output,
        ...(usage ? { usage } : {}),
        ...(responseId ? { responseId } : {}),
      }
    } catch (error) {
      return {
        ...result,
        stopReason: options?.signal?.aborted ? 'aborted' : 'error',
        errorMessage: error instanceof Error ? error.message : String(error),
      }
    }
  },
})
