import type { ChatImage } from '../../../shared/chat/chat.js'
import type { ImagePreviewItem } from 'pxd'
import { i18n } from '../../i18n/index.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { attachmentSrc } from './attachments.js'

/** Image bytes by part id; events carry the id only, so bytes are read on first draw. */
const cache = new Map<string, ChatImage>()

/** Cached pictures before the least recently used one is dropped. */
const maxCachedImages = 32

/** Re-inserted on access, so the first key is the least recently used. */
const keep = (id: string, image: ChatImage) => {
  cache.delete(id)
  cache.set(id, image)

  if (cache.size > maxCachedImages) {
    const oldest = cache.keys().next().value

    if (oldest !== undefined) {
      cache.delete(oldest)
    }
  }
}

// Two draws of the same picture (the bubble and the preview it opens) share one request
const pending = new Map<string, Promise<ChatImage | undefined>>()

/** Seeds the cache from bytes that arrived with a part. */
export const rememberImage = (image: { id: string; mimeType: string; data?: string }) => {
  if (image.data) {
    keep(image.id, { mimeType: image.mimeType, data: image.data })
  }
}

export const ensureImage = (messageId: string, partId: string): Promise<ChatImage | undefined> => {
  const cached = cache.get(partId)

  if (cached) {
    keep(partId, cached)

    return Promise.resolve(cached)
  }

  const known = pending.get(partId)

  if (known) {
    return known
  }

  const request = (api?.chat.image(messageId, partId) ?? Promise.resolve(null))
    .then((image) => {
      if (image) {
        keep(partId, image)
      }

      return image ?? undefined
    })
    .catch(() => undefined)
    .finally(() => pending.delete(partId))

  pending.set(partId, request)

  return request
}

const loaders = new Map<string, () => Promise<string>>()
/** Retry budget for a part drawn before its row exists; the loader is rebuilt on demand. */
const attempts = new Map<string, number>()
const maxAttempts = 3
const maxLoaders = 128

/** A stable loader per picture; bytes already in the part are moved into the cache first. */
export const imageLoader = (
  messageId: string,
  part: { id: string; mimeType: string; data?: string },
): (() => Promise<string>) => {
  const key = `${messageId}:${part.id}`
  const known = loaders.get(key)

  if (known) {
    return known
  }

  // Seeded before the closure exists, so the closure captures the id and not the bytes it arrived
  // with: a tool part is broadcast whole, and keeping it here would keep a copy outside the cache
  rememberImage(part)

  const partId = part.id

  const loader = async () => {
    try {
      const image = await ensureImage(messageId, partId)

      if (!image) {
        throw new Error('image unavailable')
      }

      attempts.delete(key)

      return attachmentSrc(image)
    } catch (error) {
      const tries = (attempts.get(key) ?? 0) + 1

      attempts.set(key, tries)

      // Forgotten so the next render tries again — a part drawn mid-run has no row to read yet —
      // but only a few times: a row that stays empty is a picture that is simply gone
      if (tries < maxAttempts) {
        loaders.delete(key)
      }

      throw error
    }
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
