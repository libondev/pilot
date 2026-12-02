import type { ChatImage } from '../../shared/chat/chat.js'
import { nativeImage } from 'electron'
import { readMessageImage } from '../../shared/chat/chat-store.js'
import { chatImageBytesOf } from '../../shared/chat/chat.js'

/** A media strip draws at most this large; the viewer reads the full picture by part id. */
const thumbEdge = 256
const maxCachedBytes = 16 * 1024 * 1024

const cache = new Map<string, ChatImage>()
let cachedBytes = 0

const keyOf = (messageId: string, partId: string) => `${messageId}:${partId}`

/** Re-inserted on access, so the first key is the least recently used. */
const keep = (key: string, image: ChatImage) => {
  const previous = cache.get(key)

  if (previous) {
    cachedBytes -= chatImageBytesOf(previous.data)
  }

  cache.delete(key)
  cache.set(key, image)
  cachedBytes += chatImageBytesOf(image.data)

  for (const [oldest, value] of cache) {
    if (cachedBytes <= maxCachedBytes || oldest === key) {
      break
    }

    cache.delete(oldest)
    cachedBytes -= chatImageBytesOf(value.data)
  }
}

/** A format `nativeImage` cannot decode falls back to the renderer's own canvas path. */
const thumbOf = (image: ChatImage): ChatImage | undefined => {
  try {
    const source = nativeImage.createFromBuffer(Buffer.from(image.data, 'base64'))

    if (source.isEmpty()) {
      return undefined
    }

    const { width, height } = source.getSize()
    const longest = Math.max(width, height)

    if (longest <= thumbEdge) {
      return image
    }

    const scale = thumbEdge / longest
    const resized = source.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: 'good',
    })
    const png = resized.toPNG()

    return png.length > 0 ? { data: png.toString('base64'), mimeType: 'image/png' } : undefined
  } catch {
    return undefined
  }
}

/** The small copy a media strip draws; null when the row is gone or the format cannot be decoded. */
export const readMessageThumb = (messageId: string, partId: string): ChatImage | null => {
  const key = keyOf(messageId, partId)
  const cached = cache.get(key)

  if (cached) {
    keep(key, cached)

    return cached
  }

  const image = readMessageImage(messageId, partId)

  if (!image) {
    return null
  }

  const thumb = thumbOf(image)

  if (!thumb) {
    return null
  }

  keep(key, thumb)

  return thumb
}
