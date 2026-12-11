import type { ChatImage } from '../../shared/chat/chat.js'
import { nativeImage } from 'electron'
import { readMessageImage } from '../../shared/chat/chat-store.js'
import { chatImageBytesOf } from '../../shared/chat/chat.js'
import { createByteLru, imageCacheKey, imageThumbEdge } from '../../shared/core/byte-lru.js'

const cache = createByteLru<ChatImage>(16 * 1024 * 1024, (image) => chatImageBytesOf(image.data))

const thumbOf = (image: ChatImage): ChatImage | undefined => {
  try {
    const source = nativeImage.createFromBuffer(Buffer.from(image.data, 'base64'))

    if (source.isEmpty()) {
      return undefined
    }

    const { width, height } = source.getSize()
    const longest = Math.max(width, height)

    if (longest <= imageThumbEdge) {
      return image
    }

    const scale = imageThumbEdge / longest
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

export const readMessageThumb = (messageId: string, partId: string): ChatImage | null => {
  const key = imageCacheKey(messageId, partId)
  const cached = cache.get(key)

  if (cached) {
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

  return cache.set(key, thumb)
}
