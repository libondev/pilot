import type { ChatImage } from '../../../shared/chat/chat.js'
import type { ImagePreviewItem } from 'pxd'
import { i18n } from '../../i18n/index.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { attachmentSrc } from './attachments.js'

/**
 * Image bytes by part id. A state event carries an image part without its bytes — the state holds
 * the whole conversation, and every emit would otherwise clone every picture into the window — so a
 * picture is read from the database the first time it is drawn and kept while the window lives.
 */
const cache = new Map<string, ChatImage>()

// Two draws of the same picture (the bubble and the preview it opens) share one request
const pending = new Map<string, Promise<ChatImage | undefined>>()

/**
 * Seeds the cache from bytes that arrived with a part. A tool part is broadcast whole when its call
 * finishes, so the picture is in hand before the first state snapshot strips it.
 */
export const rememberImage = (image: { id: string; mimeType: string; data?: string }) => {
  if (image.data && !cache.has(image.id)) {
    cache.set(image.id, { mimeType: image.mimeType, data: image.data })
  }
}

export const ensureImage = (messageId: string, partId: string): Promise<ChatImage | undefined> => {
  const cached = cache.get(partId)

  if (cached) {
    return Promise.resolve(cached)
  }

  const known = pending.get(partId)

  if (known) {
    return known
  }

  const request = (api?.chat.image(messageId, partId) ?? Promise.resolve(null))
    .then((image) => {
      if (image) {
        cache.set(partId, image)
      }

      return image ?? undefined
    })
    .catch(() => undefined)
    .finally(() => pending.delete(partId))

  pending.set(partId, request)

  return request
}

const loaders = new Map<string, () => Promise<string>>()
/** How often one picture was asked for and not there yet; a part drawn mid-run has no row at all. */
const attempts = new Map<string, number>()
const maxAttempts = 3

/**
 * A loader for the preview component, stable per picture: it compares loaders by identity to decide
 * whether a picture has to be read again. Bytes that arrived with the part are moved into the cache
 * first, so a tool result drawn while it streams needs no read at all.
 */
export const imageLoader = (
  messageId: string,
  part: { id: string; mimeType: string; data?: string },
): (() => Promise<string>) => {
  const key = `${messageId}:${part.id}`
  const known = loaders.get(key)

  if (known) {
    return known
  }

  const loader = async () => {
    rememberImage(part)

    try {
      const image = await ensureImage(messageId, part.id)

      if (!image) {
        throw new Error('image unavailable')
      }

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
