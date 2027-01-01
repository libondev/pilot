import type { ChatImage } from '../../../shared/chat/chat.js'
import type { ImageLimits, ImageProcessor } from './limits.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isChatImageMimeType } from '../../../shared/chat/chat.js'
import { messageOf } from '../../../shared/core/guards.js'
import { isBase64 } from '../../../shared/core/image-bytes.js'
import { unpackedAsarPath } from '../../../shared/core/path-text.js'
import { detectImageFormat } from './detect.js'
import { preparedNotes } from './limits.js'
import { DEFAULT_IDLE_MS, installedPiImages } from './pi-images.js'
import { threadedImages } from './thread.js'

export { DEFAULT_IMAGE_LIMITS, resolveImageLimits } from './limits.js'

const defaultWorkerIdleMs = 30_000

let sharedProcessor: ImageProcessor | undefined

const workerFileUrl = (): URL => {
  if (import.meta.url.endsWith('.ts')) {
    return new URL('./pi-images-worker.ts', import.meta.url)
  }

  const built = fileURLToPath(new URL('../image-worker/index.js', import.meta.url))

  return pathToFileURL(unpackedAsarPath(built))
}

const defaultImageProcessor = (): ImageProcessor => {
  sharedProcessor ??= threadedImages(workerFileUrl(), defaultWorkerIdleMs, async () =>
    installedPiImages({ kind: 'idle', ms: DEFAULT_IDLE_MS }),
  )

  return sharedProcessor
}

type FittedImage =
  | {
      readonly kind: 'fitted'
      readonly image: { readonly type: 'image'; readonly data: string; readonly mimeType: string }
      readonly notes: readonly string[]
    }
  | { readonly kind: 'omitted'; readonly note: string }

const omitted = (mimeType: string, reason: string): Extract<FittedImage, { kind: 'omitted' }> => ({
  kind: 'omitted',
  note: `An image (${mimeType}) cannot be prepared for the model and was left out${reason}.`,
})

/**
 * Decodes and fits `bytes` to `limits`, overriding misleading declared MIME types with magic bytes.
 * Corrupt, oversized, or undecodable images are omitted rather than stored into the transcript.
 */
export const fitImage = async (
  bytes: Uint8Array,
  mimeType: string,
  limits: ImageLimits,
  processor: ImageProcessor = defaultImageProcessor(),
): Promise<FittedImage> => {
  const effectiveMime = detectImageFormat(bytes) ?? mimeType
  let prepared

  try {
    prepared = await processor.prepare(bytes, effectiveMime, limits)
  } catch (error) {
    return omitted(mimeType, `: ${messageOf(error)}`)
  }

  if (prepared === undefined) {
    return omitted(mimeType, '')
  }

  return {
    kind: 'fitted',
    image: { type: 'image', data: prepared.data, mimeType: prepared.mimeType },
    notes: preparedNotes(prepared),
  }
}

/** Fits every chat image in order, preserving names and returning notes for resized/omitted items. */
export const fitChatImages = async (
  images: readonly ChatImage[],
  limits: ImageLimits,
  processor: ImageProcessor = defaultImageProcessor(),
): Promise<{ images: ChatImage[]; notes: string[] }> => {
  const kept: ChatImage[] = []
  const notes: string[] = []

  for (const image of images) {
    if (!isBase64(image.data)) {
      notes.push(omitted(image.mimeType, ': invalid base64 payload').note)
      continue
    }

    const bytes = Buffer.from(image.data, 'base64')
    const fitted = await fitImage(bytes, image.mimeType, limits, processor)

    if (fitted.kind === 'omitted') {
      notes.push(fitted.note)
      continue
    }

    if (!isChatImageMimeType(fitted.image.mimeType)) {
      notes.push(omitted(fitted.image.mimeType, '').note)
      continue
    }

    kept.push({
      data: fitted.image.data,
      mimeType: fitted.image.mimeType,
      ...(image.name ? { name: image.name } : {}),
    })
    notes.push(...fitted.notes)
  }

  return { images: kept, notes }
}
