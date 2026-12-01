import type { ChatImage, ChatPicture } from '../../../shared/chat/chat.js'
import type { ImagePreviewItem } from 'pxd'
import { chatImageBytesOf } from '../../../shared/chat/chat.js'
import { i18n } from '../../i18n/index.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { attachmentSrc } from './attachments.js'

/** A picture plus the data URL built from it; that string copies the whole picture, so it is kept. */
type CachedImage = ChatImage & { src: string }

/** Bytes by message and part id: part ids repeat across replies. */
const cache = new Map<string, CachedImage>()

/** Decoded bytes the cache may hold: one generated picture can be five megabytes. */
const maxCachedBytes = 48 * 1024 * 1024

let cachedBytes = 0

const keyOf = (messageId: string, partId: string) => `${messageId}:${partId}`

/** Re-inserted on access, so the first key is the least recently used. */
const keep = (key: string, image: ChatImage): CachedImage => {
  const previous = cache.get(key)

  if (previous) {
    cachedBytes -= chatImageBytesOf(previous.data)
  }

  const entry: CachedImage = {
    ...image,
    // The same bytes keep the URL already built: rebuilding it is a full copy of the picture
    src: previous && previous.data === image.data ? previous.src : attachmentSrc(image),
  }

  cache.delete(key)
  cache.set(key, entry)
  cachedBytes += chatImageBytesOf(image.data)

  for (const [oldest, value] of cache) {
    // The newest picture stays even when it alone is over the budget: dropping it would loop
    if (cachedBytes <= maxCachedBytes || oldest === key) {
      break
    }

    cache.delete(oldest)
    cachedBytes -= chatImageBytesOf(value.data)
  }

  return entry
}

// Two draws of the same picture (the bubble and the preview it opens) share one request
const pending = new Map<string, Promise<CachedImage | undefined>>()

const rememberImage = (messageId: string, image: ChatPicture) => {
  if (image.data) {
    keep(keyOf(messageId, image.id), { mimeType: image.mimeType, data: image.data })
  }
}

export const ensureImage = (
  messageId: string,
  partId: string,
): Promise<CachedImage | undefined> => {
  const key = keyOf(messageId, partId)
  const cached = cache.get(key)

  if (cached) {
    return Promise.resolve(keep(key, cached))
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
  // Captured before the closure exists, so it holds the id and not the bytes the part arrived with
  const partId = part.id
  const key = keyOf(messageId, partId)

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

    if (oldest !== undefined) {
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

/** A media strip draws a thumbnail at most this large; the viewer still reads the full picture. */
const thumbEdge = 256
/** Thumbnails are small, so the cache holds many more of them than the full pictures. */
const maxThumbBytes = 8 * 1024 * 1024
const thumbs = new Map<string, string>()
const thumbLoaders = new Map<string, () => Promise<string>>()
let thumbBytes = 0

/** Re-inserted on access, so the first key is the least recently used. */
const keepThumb = (key: string, thumb: string) => {
  const previous = thumbs.get(key)

  if (previous) {
    thumbBytes -= previous.length
  }

  thumbs.delete(key)
  thumbs.set(key, thumb)
  thumbBytes += thumb.length

  for (const [oldest, value] of thumbs) {
    if (thumbBytes <= maxThumbBytes || oldest === key) {
      break
    }

    thumbs.delete(oldest)
    thumbBytes -= value.length
  }
}

/** The decoded picture is what fills memory; a small canvas copy makes a long strip cheap. */
const shrink = async (src: string): Promise<string> => {
  const image = new Image()
  image.src = src
  await image.decode()

  const longest = Math.max(image.naturalWidth, image.naturalHeight)

  if (longest <= thumbEdge) {
    return src
  }

  const scale = thumbEdge / longest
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

/** The small copy a thumb draws. A failed decode falls back to the full picture. */
export const thumbLoader = (messageId: string, part: ChatPicture): (() => Promise<string>) => {
  const key = keyOf(messageId, part.id)
  const known = thumbs.get(key)

  if (known) {
    keepThumb(key, known)

    return () => Promise.resolve(known)
  }

  const existing = thumbLoaders.get(key)

  if (existing) {
    return existing
  }

  const loader = async () => {
    // Main decodes and resizes without sending the full picture first; a format it cannot read
    // falls back to the renderer's own canvas path below.
    const request = api?.chat.imageThumb?.(messageId, part.id)
    const fromMain = request ? await request.catch(() => null) : null

    if (fromMain) {
      const src = attachmentSrc(fromMain)
      keepThumb(key, src)

      return src
    }

    const source = await imageLoader(messageId, part)()

    try {
      const thumb = await shrink(source)
      keepThumb(key, thumb)

      return thumb
    } catch {
      // A decode or canvas failure still shows the picture the strip asked for
      return source
    }
  }

  thumbLoaders.set(key, loader)

  if (thumbLoaders.size > maxLoaders) {
    const oldest = thumbLoaders.keys().next().value

    if (oldest !== undefined) {
      thumbLoaders.delete(oldest)
    }
  }

  return loader
}
