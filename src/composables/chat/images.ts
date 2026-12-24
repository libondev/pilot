import type { ChatImage, ChatPicture } from '../../../shared/chat/chat.js'
import type { ImagePreviewItem } from 'pxd'
import { isNil } from 'pxd/utils/is'
import { createByteLru, imageCacheKey, imageThumbEdge } from '../../../shared/core/byte-lru.js'
import { i18n } from '../../i18n/index.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { attachmentSrc } from './attachments.js'

type CachedImage = ChatImage & { src: string }

// An entry holds both the base64 source and the data URL string built from it; count the strings it
// keeps, not the decoded bytes, so the cap matches JS memory (decoded bitmaps stay outside it).
const cache = createByteLru<CachedImage>(
  48 * 1024 * 1024,
  (image) => image.data.length + image.src.length,
)

const keep = (key: string, image: ChatImage): CachedImage => {
  const previous = cache.peek(key)
  const entry: CachedImage = {
    ...image,
    src: previous && previous.data === image.data ? previous.src : attachmentSrc(image),
  }

  return cache.set(key, entry)
}

const pending = new Map<string, Promise<CachedImage | undefined>>()

const rememberImage = (messageId: string, image: ChatPicture) => {
  if (image.data) {
    keep(imageCacheKey(messageId, image.id), { mimeType: image.mimeType, data: image.data })
  }
}

export const ensureImage = (
  messageId: string,
  partId: string,
): Promise<CachedImage | undefined> => {
  const key = imageCacheKey(messageId, partId)
  const cached = cache.get(key)

  if (cached) {
    return Promise.resolve(cached)
  }

  const known = pending.get(key)

  if (known) {
    return known
  }

  const request = (api?.chat.image(messageId, partId) ?? Promise.resolve(null))
    .then((image) => (image ? keep(key, image) : undefined))
    .catch(() => undefined)
    .finally(() => pending.delete(key))

  pending.set(key, request)

  return request
}

const loaders = new Map<string, () => Promise<string>>()
const maxAttempts = 4
/** The wait grows per attempt; the total covers one snapshot interval of the run that writes the row. */
const retryDelayMs = 400
const maxLoaders = 128

/** A stable loader per picture; bytes already in the part are moved into the cache first. */
export const imageLoader = (messageId: string, part: ChatPicture): (() => Promise<string>) => {
  const partId = part.id
  const key = imageCacheKey(messageId, partId)

  // Seeded on every call: a part can arrive without bytes first and with them on the next event
  rememberImage(messageId, part)

  const known = loaders.get(key)

  if (known) {
    return known
  }

  const loader = async () => {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const image = await ensureImage(messageId, partId)

      if (image) {
        return image.src
      }

      if (attempt < maxAttempts) {
        // A part drawn mid-run has no row to read yet; the row appears with the next snapshot
        await new Promise<void>((resolve) => setTimeout(resolve, attempt * retryDelayMs))
      }
    }

    throw new Error('image unavailable')
  }

  loaders.set(key, loader)

  if (loaders.size > maxLoaders) {
    const oldest = loaders.keys().next().value

    if (!isNil(oldest)) {
      loaders.delete(oldest)
    }
  }

  return loader
}

/** What the preview component takes; loaders are memoised, so calling it per render is fine. */
export const previewItemsOf = (
  messageId: string,
  parts: readonly { id: string; mimeType: string; name?: string; data?: string }[],
): ImagePreviewItem[] =>
  parts.map((part, index) => ({
    src: imageLoader(messageId, part),
    alt: part.name ?? i18n.global.t('chat.imageAlt', { index: index + 1 }),
  }))

const thumbs = createByteLru<string>(8 * 1024 * 1024, (thumb) => thumb.length)
const thumbLoaders = new Map<string, () => Promise<string>>()

const shrink = async (src: string): Promise<string> => {
  const image = new Image()
  image.src = src
  await image.decode()

  const longest = Math.max(image.naturalWidth, image.naturalHeight)

  if (longest <= imageThumbEdge) {
    return src
  }

  const scale = imageThumbEdge / longest
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')

  if (!context) {
    return src
  }

  context.drawImage(image, 0, 0, canvas.width, canvas.height)

  return canvas.toDataURL('image/webp', 0.82)
}

export const thumbLoader = (messageId: string, part: ChatPicture): (() => Promise<string>) => {
  const key = imageCacheKey(messageId, part.id)
  const known = thumbs.get(key)

  if (known) {
    return () => Promise.resolve(known)
  }

  const existing = thumbLoaders.get(key)

  if (existing) {
    return existing
  }

  const loader = async () => {
    const request = api?.chat.imageThumb?.(messageId, part.id)
    const fromMain = request ? await request.catch(() => null) : null

    if (fromMain) {
      return thumbs.set(key, attachmentSrc(fromMain))
    }

    const source = await imageLoader(messageId, part)()

    try {
      return thumbs.set(key, await shrink(source))
    } catch {
      return source
    }
  }

  thumbLoaders.set(key, loader)

  if (thumbLoaders.size > maxLoaders) {
    const oldest = thumbLoaders.keys().next().value

    if (!isNil(oldest)) {
      thumbLoaders.delete(oldest)
    }
  }

  return loader
}
