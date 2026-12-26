import type { ChatImage } from '../../../shared/chat/chat.js'
import type { ImageLimits, ImageProcessor } from './limits.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fitChatImages as fitChatImagesWith, fitImage as fitImageWith } from './fit.js'
import { DEFAULT_IDLE_MS, installedPiImages, unpackedAsarPath } from './pi-images.js'
import { threadedImages } from './thread.js'

export { detectImageFormat, exifOrientation, imageDimensions } from './detect.js'
export { type FittedImage } from './fit.js'
export {
  DEFAULT_IMAGE_LIMITS,
  type ImageLimits,
  type ImageProcessor,
  INLINE_IMAGE_TYPES,
  type ModelImageResizeLike,
  type PreparedImage,
  preparedNotes,
  resolveImageLimits,
} from './limits.js'
export { installedPiImages, PiImages, unpackedAsarPath } from './pi-images.js'

const defaultWorkerIdleMs = 30_000

let sharedProcessor: ImageProcessor | undefined

const workerFileUrl = (): URL => {
  if (import.meta.url.endsWith('.ts')) {
    return new URL('./pi-images-worker.ts', import.meta.url)
  }

  const built = fileURLToPath(new URL('../image-worker/index.js', import.meta.url))

  return pathToFileURL(unpackedAsarPath(built))
}

export const defaultImageProcessor = (): ImageProcessor => {
  sharedProcessor ??= threadedImages(workerFileUrl(), defaultWorkerIdleMs, async () =>
    installedPiImages({ kind: 'idle', ms: DEFAULT_IDLE_MS }),
  )

  return sharedProcessor
}

export const fitImage = (
  bytes: Uint8Array,
  mimeType: string,
  limits: ImageLimits,
  processor: ImageProcessor = defaultImageProcessor(),
) => fitImageWith(bytes, mimeType, limits, processor)

export const fitChatImages = (
  images: readonly ChatImage[],
  limits: ImageLimits,
  processor: ImageProcessor = defaultImageProcessor(),
) => fitChatImagesWith(images, limits, processor)
