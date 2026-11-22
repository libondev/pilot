import type { ChatImage } from '../../../shared/chat/chat.js'
import { isChatImageMimeType, maxChatImageBytes } from '../../../shared/chat/chat.js'

/** A paste becomes an attachment in the renderer: the clipboard hands over a `File`, the canvas decodes. */

/** Long edge the providers still read at full detail; anything larger is downscaled, not refused. */
const maxEdge = 1568

/** Past this a screenshot is re-encoded even when its size is within the edge: bytes are the cost. */
const keepOriginalBytes = 1.5 * 1024 * 1024

/** Decoded bytes of one image, from its base64 length: four characters carry three bytes. */
export const imageBytes = (image: ChatImage) => Math.floor((image.data.length * 3) / 4)

export const attachmentSrc = (image: ChatImage) => `data:${image.mimeType};base64,${image.data}`

const base64Of = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()

    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : ''
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error ?? new Error('image could not be read'))
    reader.readAsDataURL(blob)
  })

/** An image with any transparent pixel is kept as PNG; the rest goes to JPEG, which is far smaller. */
const isTransparent = (context: CanvasRenderingContext2D, width: number, height: number) => {
  const { data } = context.getImageData(0, 0, width, height)

  for (let index = 3; index < data.length; index += 4) {
    if (data[index] !== 255) {
      return true
    }
  }

  return false
}

const encode = (canvas: HTMLCanvasElement, mimeType: string): ChatImage => {
  const url = canvas.toDataURL(mimeType, 0.82)

  return { mimeType, data: url.slice(url.indexOf(',') + 1) }
}

const reencode = (bitmap: ImageBitmap): ChatImage | undefined => {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))

  const context = canvas.getContext('2d')

  if (!context) {
    return undefined
  }

  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)

  const lossless = isTransparent(context, canvas.width, canvas.height)
    ? encode(canvas, 'image/png')
    : undefined
  const image = lossless ?? encode(canvas, 'image/jpeg')

  // A PNG screenshot can still be too large; a lossy copy always fits where the original would not
  return imageBytes(image) > maxChatImageBytes ? encode(canvas, 'image/jpeg') : image
}

const imageOf = async (file: File): Promise<ChatImage | undefined> => {
  const bitmap = await createImageBitmap(file)

  try {
    // An image already small enough keeps its own bytes, so text in a screenshot stays crisp
    const fits =
      Math.max(bitmap.width, bitmap.height) <= maxEdge &&
      isChatImageMimeType(file.type) &&
      file.size <= keepOriginalBytes

    const image = fits ? { mimeType: file.type, data: await base64Of(file) } : reencode(bitmap)

    return image ? { ...image, ...(file.name ? { name: file.name } : {}) } : undefined
  } finally {
    bitmap.close()
  }
}

/** The formats every provider takes as-is, which are also the ones the canvas can decode. */
export const isAttachableImage = (file: File) => isChatImageMimeType(file.type)

export const clipboardImages = (data: DataTransfer | null): File[] =>
  Array.from(data?.items ?? []).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null

    return file && isAttachableImage(file) ? [file] : []
  })

/** `dropped` counts the files that could not be decoded. */
export type ReadImagesResult = { images: ChatImage[]; dropped: number }

export const readImages = async (files: readonly File[]): Promise<ReadImagesResult> => {
  const images: ChatImage[] = []

  for (const file of files) {
    const image = await imageOf(file).catch(() => undefined)

    if (image) {
      images.push(image)
    }
  }

  return { images, dropped: files.length - images.length }
}
