import type { HttpImageStrategy } from './http-image-api.js'
import type {
  ImageApi,
  ImageModel,
  ImagesOutputContent,
  ProviderImages,
} from '@earendil-works/pi-ai'
import { isRecord } from '../core/guards.js'
import { imageMimeTypeOf, inlineImageOf } from '../core/image-bytes.js'
import { buildImageUsage, countOf, createHttpImageApi, hasHeader } from './http-image-api.js'
import { googleImageThinkingConfig } from './image-thinking.js'

type GeminiInputPart = { text: string } | { inlineData: { mimeType: string; data: string } }

const imageSizeOf = (size: string | undefined): string | undefined => {
  const trimmed = size?.trim()

  if (!trimmed) {
    return undefined
  }

  if (/^\d+(?:\.\d+)?\s*[kK]$/.test(trimmed)) {
    return trimmed.replace(/\s+/g, '').toUpperCase()
  }

  return /^\d+$/.test(trimmed) ? trimmed : undefined
}

const imageConfigOf = (aspectRatio: string | undefined, size: string | undefined) => {
  const ratio = aspectRatio?.trim()
  const imageSize = imageSizeOf(size)

  if (!ratio && !imageSize) {
    return undefined
  }

  return {
    ...(ratio ? { aspectRatio: ratio } : {}),
    ...(imageSize ? { imageSize } : {}),
  }
}

const rawInlineDataOf = (part: Record<string, unknown>) => {
  if (isRecord(part.inlineData)) {
    return part.inlineData
  }

  if (isRecord(part.inline_data)) {
    return part.inline_data
  }

  return undefined
}

const declaredMimeOf = (raw: Record<string, unknown>) => {
  if (typeof raw.mimeType === 'string') {
    return raw.mimeType
  }

  if (typeof raw.mime_type === 'string') {
    return raw.mime_type
  }

  return undefined
}

const resolvedMimeOf = (
  declared: string | undefined,
  inlineMime: string | undefined,
  data: string,
) => {
  if (declared?.startsWith('image/')) {
    return declared
  }

  if (inlineMime?.startsWith('image/')) {
    return inlineMime
  }

  return imageMimeTypeOf(data)
}

const inlineDataOf = (part: Record<string, unknown>) => {
  const raw = rawInlineDataOf(part)

  if (!raw) {
    return undefined
  }

  const inline = inlineImageOf(raw.data)

  if (!inline) {
    return undefined
  }

  return {
    type: 'image' as const,
    data: inline.data,
    mimeType: resolvedMimeOf(declaredMimeOf(raw), inline.mimeType, inline.data),
  }
}

const imageTokensOf = (raw: Record<string, unknown>): number | undefined => {
  const details = raw.candidatesTokensDetails

  if (!Array.isArray(details)) {
    return undefined
  }

  let sum = 0
  let found = false

  for (const entry of details) {
    if (!isRecord(entry) || entry.modality !== 'IMAGE') {
      continue
    }

    const tokens = countOf(entry.tokenCount)

    if (tokens !== undefined) {
      sum += tokens
      found = true
    }
  }

  return found ? sum : undefined
}

const usageOf = (raw: Record<string, unknown>, model: ImageModel<ImageApi>) => {
  const input = countOf(raw.promptTokenCount) ?? 0
  const cacheRead = countOf(raw.cachedContentTokenCount) ?? 0
  const candidates = countOf(raw.candidatesTokenCount) ?? 0
  const thoughts = countOf(raw.thoughtsTokenCount) ?? 0
  const output = candidates + thoughts
  const imageOutput = imageTokensOf(raw) ?? (candidates > 0 ? candidates : undefined)

  return buildImageUsage(model, {
    input,
    output,
    cacheRead,
    totalTokens: countOf(raw.totalTokenCount) ?? input + output,
    ...(imageOutput !== undefined ? { imageOutput } : {}),
  })
}

const blockMessageOf = (body: unknown): string | undefined => {
  if (
    !isRecord(body) ||
    !isRecord(body.promptFeedback) ||
    typeof body.promptFeedback.blockReason !== 'string' ||
    !body.promptFeedback.blockReason
  ) {
    return undefined
  }

  return typeof body.promptFeedback.blockReasonMessage === 'string' &&
    body.promptFeedback.blockReasonMessage
    ? body.promptFeedback.blockReasonMessage
    : `Request blocked: ${body.promptFeedback.blockReason}`
}

const googleImageStrategy: HttpImageStrategy = {
  plan: (model, context, options) => {
    const parts = context.input.flatMap<GeminiInputPart>((block) => {
      if (block.type === 'text') {
        const text = block.text.trim()

        return text ? [{ text }] : []
      }

      return [{ inlineData: { mimeType: block.mimeType, data: block.data } }]
    })

    if (parts.length === 0) {
      return { errorMessage: 'There is no prompt to draw.' }
    }

    const modelPath = model.id.replace(/^models\//, '')
    const headers: Record<string, string> = {
      ...model.headers,
      ...options?.headers,
      'content-type': 'application/json',
    }

    if (options?.apiKey && !hasHeader(headers, 'x-goog-api-key')) {
      headers['x-goog-api-key'] = options.apiKey
    }

    const imageConfig = imageConfigOf(options?.aspectRatio, options?.size)
    const thinkingConfig = googleImageThinkingConfig(model)

    return {
      url: `${model.baseUrl.replace(/\/+$/, '')}/models/${encodeURIComponent(modelPath)}:generateContent`,
      headers,
      hasFrame: imageConfig !== undefined,
      body: (withFrame) => ({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          ...(thinkingConfig ? { thinkingConfig } : {}),
          ...(withFrame && imageConfig ? { imageConfig } : {}),
        },
      }),
    }
  },
  frameRefused: (message) =>
    /image_?config|image_?size|aspect_?ratio|size|dimension|resolution/i.test(message),
  parse: (body, model) => {
    const blocked = blockMessageOf(body)

    if (blocked) {
      return { ok: false, errorMessage: blocked }
    }

    const output: ImagesOutputContent[] = []
    const candidates = isRecord(body) && Array.isArray(body.candidates) ? body.candidates : []
    let finishReason: string | undefined

    for (const candidate of candidates) {
      if (!isRecord(candidate)) {
        continue
      }

      if (!finishReason && typeof candidate.finishReason === 'string') {
        finishReason = candidate.finishReason
      }

      const content = isRecord(candidate.content) ? candidate.content : undefined
      const candidateParts = content && Array.isArray(content.parts) ? content.parts : []

      for (const part of candidateParts) {
        if (!isRecord(part) || part.thought === true) {
          continue
        }

        const image = inlineDataOf(part)

        if (image) {
          output.push(image)
          continue
        }

        if (typeof part.text === 'string' && part.text.trim()) {
          output.push({ type: 'text', text: part.text })
        }
      }
    }

    const hasImage = output.some((block) => block.type === 'image')

    if (!hasImage) {
      const text = output
        .flatMap((block) => (block.type === 'text' ? [block.text.trim()] : []))
        .join('\n')
      const reason =
        text ||
        (finishReason && finishReason !== 'STOP'
          ? `The provider returned no picture (${finishReason}).`
          : 'The provider returned no picture.')

      return { ok: false, errorMessage: reason }
    }

    const usage =
      isRecord(body) && isRecord(body.usageMetadata)
        ? usageOf(body.usageMetadata, model)
        : undefined
    const responseId =
      isRecord(body) && typeof body.responseId === 'string' ? body.responseId : undefined

    return {
      ok: true,
      output,
      ...(usage ? { usage } : {}),
      ...(responseId ? { responseId } : {}),
    }
  },
}

/**
 * Gemini's native image generation API — `POST {baseUrl}/models/{model}:generateContent` —
 * returning inline base64 parts alongside optional text. Interim `thought: true` parts emitted
 * by thinking image models are skipped so only final output reaches the caller.
 */
export const googleImagesApi = (): ProviderImages => createHttpImageApi(googleImageStrategy)
