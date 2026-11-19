import type { ChatImage, ChatPicture } from '../../../shared/chat/chat.js'
import type { ImagePreviewItem } from 'pxd'
import { chatImageBytesOf } from '../../../shared/chat/chat.js'
import { i18n } from '../../i18n/index.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { attachmentSrc } from './attachments.js'

/** A picture plus the data URL built from it: that string copies the whole picture, so it is kept. */
type CachedImage = ChatImage & { src: string }

/** Bytes by message and part id: part ids repeat across replies. */
const cache = new Map<string, CachedImage>()

/**
 * Decoded bytes the cache may hold. A count is the wrong unit here: one generated picture can be
 * five megabytes, and thirty-two of them would be a resident copy of a conversation's whole output.
 */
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

/** Seeds the cache from bytes that arrived with a part. */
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
/** The wait grows per attempt, and the total covers one snapshot interval of the run that writes the row. */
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

/**
 * What the preview component takes: one item per picture, each with a stable loader and a name a
 * screen reader can read. Calling it on every render is fine — the loaders are memoised.
 */
export const previewItemsOf = (
  messageId: string,
  parts: readonly { id: string; mimeType: string; name?: string; data?: string }[],
): ImagePreviewItem[] =>
  parts.map((part, index) => ({
    src: imageLoader(messageId, part),
    alt: part.name ?? i18n.global.t('chat.imageAlt', { index: index + 1 }),
  }))
