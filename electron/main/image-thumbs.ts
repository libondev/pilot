import type { ChatImage } from '../../shared/chat/chat.js'
import { readMessageImageRaw } from '../../shared/chat/chat-store.js'
import { chatImageBytesOf } from '../../shared/chat/chat.js'
import { createByteLru, imageCacheKey, imageThumbEdge } from '../../shared/core/byte-lru.js'
import { fitImage } from './images/index.js'

const cache = createByteLru<ChatImage>(16 * 1024 * 1024, (image) => chatImageBytesOf(image.data))
const inFlight = new Map<string, Promise<ChatImage | null>>()
const thumbLimits = {
  maxWidth: imageThumbEdge,
  maxHeight: imageThumbEdge,
  maxBytes: 512 * 1024,
}

const thumbOf = async (bytes: Uint8Array, mimeType: string): Promise<ChatImage | null> => {
  try {
    const fitted = await fitImage(bytes, mimeType, thumbLimits)

    if (fitted.kind === 'fitted') {
      return { data: fitted.image.data, mimeType: fitted.image.mimeType }
    }
  } catch {
    // Fall back to the original image bytes if the worker cannot decode this format.
  }

  return bytes.length > 0 ? { data: Buffer.from(bytes).toString('base64'), mimeType } : null
}

export const readMessageThumb = (messageId: string, partId: string): Promise<ChatImage | null> => {
  const key = imageCacheKey(messageId, partId)
  const cached = cache.get(key)

  if (cached) {
    return Promise.resolve(cached)
  }

  const pending = inFlight.get(key)

  if (pending) {
    return pending
  }

  const raw = readMessageImageRaw(messageId, partId)

  if (!raw) {
    return Promise.resolve(null)
  }

  const task = thumbOf(raw.bytes, raw.mimeType)
    .then((thumb) => (thumb ? cache.set(key, thumb) : null))
    .finally(() => {
      inFlight.delete(key)
    })

  inFlight.set(key, task)

  return task
}
