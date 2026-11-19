import type { ChatImage } from '../../shared/chat/chat.js'
import { chatImageBytesOf, isChatImageMimeType, maxChatImageBytes } from '../../shared/chat/chat.js'
import { isRecord } from '../../shared/core/guards.js'

/**
 * Pictures a provider streams beside its text. Pi's `AssistantMessage` has no block for them, so the
 * normalized stream drops them; `onProviderStreamEvent` is the one place the raw chunk still exists.
 */

const dataUriPattern = /^data:([^;,]+);base64,([\s\S]+)$/
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/
const remoteUrlPattern = /^https?:\/\//

const accepted = (mimeType: string, data: string): ChatImage | undefined => {
  const clean = data.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/')

  return isChatImageMimeType(mimeType) &&
    chatImageBytesOf(clean) <= maxChatImageBytes &&
    base64Pattern.test(clean)
    ? { data: clean, mimeType }
    : undefined
}

const mimeOfFormat = (format: unknown): string | undefined => {
  switch (format) {
    case 'jpeg':
    case 'jpg':
      return 'image/jpeg'
    case 'webp':
      return 'image/webp'
    case 'gif':
      return 'image/gif'
    case 'png':
      return 'image/png'
    default:
      return undefined
  }
}

/**
 * Base64 carries the file's magic bytes at its head, which is what decides the type when a provider
 * declares no format. Labelling a JPEG as PNG is not fatal in every renderer, so guessing is worse
 * than reading what is actually there.
 */
const mimeOfBytes = (data: string): string => {
  if (data.startsWith('/9j/')) {
    return 'image/jpeg'
  }

  if (data.startsWith('UklGR')) {
    return 'image/webp'
  }

  return data.startsWith('R0lGOD') ? 'image/gif' : 'image/png'
}

const fromDataUri = (value: unknown): ChatImage | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }

  const match = dataUriPattern.exec(value)

  return match ? accepted(match[1], match[2]) : undefined
}

/** OpenRouter-style chat completions carry generated pictures in an `images` array beside the delta. */
const completionsImages = (
  chunk: Record<string, unknown>,
  onRemoteImage: () => void,
): ChatImage[] => {
  const choices = chunk.choices

  if (!Array.isArray(choices)) {
    return []
  }

  const images: ChatImage[] = []

  for (const choice of choices) {
    if (!isRecord(choice)) {
      continue
    }

    for (const holder of [choice.delta, choice.message]) {
      if (!isRecord(holder) || !Array.isArray(holder.images)) {
        continue
      }

      for (const entry of holder.images) {
        if (!isRecord(entry)) {
          continue
        }

        const url = isRecord(entry.image_url) ? entry.image_url.url : entry.image_url

        if (typeof url === 'string' && remoteUrlPattern.test(url)) {
          onRemoteImage()
        }

        const format = entry.output_format ?? holder.output_format ?? chunk.output_format
        const data = typeof entry.b64_json === 'string' ? entry.b64_json : undefined
        const image =
          fromDataUri(url) ??
          (data ? accepted(mimeOfFormat(format) ?? mimeOfBytes(data), data) : undefined)

        if (image) {
          images.push(image)
        }
      }
    }
  }

  return images
}

/** Gemini answers image prompts with an `inlineData` part, not with text and not with a URL. */
const googleImages = (chunk: Record<string, unknown>): ChatImage[] => {
  const candidates = chunk.candidates

  if (!Array.isArray(candidates)) {
    return []
  }

  const images: ChatImage[] = []

  for (const candidate of candidates) {
    const content = isRecord(candidate) ? candidate.content : undefined

    if (!isRecord(content) || !Array.isArray(content.parts)) {
      continue
    }

    for (const part of content.parts) {
      const inline = isRecord(part) ? (part.inlineData ?? part.inline_data) : undefined

      if (!isRecord(inline) || typeof inline.data !== 'string') {
        continue
      }

      const declared = inline.mimeType ?? inline.mime_type
      const mime =
        typeof declared === 'string' ? declared.split(';')[0].trim() : mimeOfBytes(inline.data)
      const image = accepted(mime, inline.data)

      if (image) {
        images.push(image)
      }
    }
  }

  return images
}

/** The Responses API delivers a finished picture as a base64 `result` on an image call item. */
const responsesImages = (chunk: Record<string, unknown>): ChatImage[] => {
  const images: ChatImage[] = []

  const take = (item: unknown) => {
    if (
      !isRecord(item) ||
      item.type !== 'image_generation_call' ||
      typeof item.result !== 'string'
    ) {
      return
    }

    const format = mimeOfFormat(item.output_format ?? item.outputFormat) ?? mimeOfBytes(item.result)
    const image = accepted(format, item.result)

    if (image) {
      images.push(image)
    }
  }

  if (chunk.type === 'response.output_item.done') {
    take(chunk.item)
  }

  if (isRecord(chunk.response) && Array.isArray(chunk.response.output)) {
    chunk.response.output.forEach(take)
  }

  return images
}

/**
 * Whatever the protocol, as accepted pictures; a chunk that carries none answers an empty list.
 * `onRemoteImage` fires when a provider hands back a link instead of bytes — the caller decides
 * whether that is worth a log line, since a streaming response repeats the same chunk shape.
 */
export const outputImagesOf = (
  chunk: unknown,
  onRemoteImage: () => void = () => {},
): ChatImage[] => {
  if (!isRecord(chunk)) {
    return []
  }

  return [
    ...completionsImages(chunk, onRemoteImage),
    ...googleImages(chunk),
    ...responsesImages(chunk),
  ]
}
