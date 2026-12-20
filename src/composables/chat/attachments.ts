import type { ChatImage } from '../../../shared/chat/chat.js'
import {
  chatImageBytesOf,
  isChatImageMimeType,
  maxChatImageBytes,
} from '../../../shared/chat/chat.js'

/** A paste becomes an attachment in the renderer: the clipboard hands over a `File`, the canvas decodes. */

/** Long edge the providers still read at full detail; anything larger is downscaled, not refused. */
const maxEdge = 1568

/** Past this a screenshot is re-encoded even when its size is within the edge: bytes are the cost. */
const keepOriginalBytes = 1.5 * 1024 * 1024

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
  return chatImageBytesOf(image.data) > maxChatImageBytes ? encode(canvas, 'image/jpeg') : image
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

    if (!image) {
      return undefined
    }

    return { ...image, ...(file.name ? { name: file.name } : {}) }
  } finally {
    bitmap.close()
  }
}

const extensionMimes: Record<string, string> = {
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

const imageMimeOf = (file: File) => {
  const declared = file.type.toLowerCase()

  if (declared.startsWith('image/')) {
    return declared === 'image/svg+xml' ? undefined : declared
  }

  const extension = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase()

  return extension ? extensionMimes[extension] : undefined
}

/** A raster image the canvas can decode and re-encode; the provider list is what needs no re-encode. */
export const isAttachableImage = (file: File) => imageMimeOf(file) !== undefined

export type ClipboardImages = {
  files: File[]
  urls: string[]
  unreadable: number
}

const bytesOfDataUrl = (source: string): { bytes: Uint8Array; mimeType: string } | undefined => {
  const match = /^data:(image\/[a-z0-9.+-]+)(;base64)?,(.*)$/is.exec(source.trim())

  if (!match || match[1].toLowerCase() === 'image/svg+xml') {
    return undefined
  }

  const mimeType = match[1].toLowerCase()

  try {
    if (match[2]) {
      const binary = atob(match[3].replace(/\s+/g, ''))
      const bytes = new Uint8Array(binary.length)

      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index)
      }

      return { bytes, mimeType }
    }

    return { bytes: new TextEncoder().encode(decodeURIComponent(match[3])), mimeType }
  } catch {
    return undefined
  }
}

const fileOfDataUrl = (source: string): File | undefined => {
  const parsed = bytesOfDataUrl(source)

  if (!parsed) {
    return undefined
  }

  const extension =
    parsed.mimeType === 'image/jpeg'
      ? 'jpg'
      : (parsed.mimeType.split('/')[1]?.split('+')[0] ?? 'png')
  const buffer = new ArrayBuffer(parsed.bytes.byteLength)
  new Uint8Array(buffer).set(parsed.bytes)
  const file = new File([buffer], `image.${extension}`, { type: parsed.mimeType })

  return isAttachableImage(file) ? file : undefined
}

/** An image copied as markup (a selected <img>, not a bitmap) arrives as HTML with a data or remote source. */
const htmlImagesOf = (data: DataTransfer | null): ClipboardImages => {
  const empty: ClipboardImages = { files: [], urls: [], unreadable: 0 }
  const html = data?.getData('text/html') ?? ''

  if (!/<img[\s>]/i.test(html)) {
    return empty
  }

  const doc = new DOMParser().parseFromString(html, 'text/html')

  if ((doc.body?.textContent ?? '').trim()) {
    return empty
  }

  const images: ClipboardImages = { files: [], urls: [], unreadable: 0 }

  for (const image of Array.from(doc.querySelectorAll('img'))) {
    const source = image.getAttribute('src')?.trim() ?? ''
    const file = source ? fileOfDataUrl(source) : undefined

    if (file) {
      images.files.push(file)
    } else if (/^https?:\/\//i.test(source)) {
      images.urls.push(source)
    } else {
      images.unreadable += 1
    }
  }

  return images
}

export const clipboardImages = (data: DataTransfer | null): ClipboardImages => {
  const items = Array.from(data?.items ?? []).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null

    return file && isAttachableImage(file) ? [file] : []
  })
  const files = items.length ? items : Array.from(data?.files ?? []).filter(isAttachableImage)

  return files.length ? { files, urls: [], unreadable: 0 } : htmlImagesOf(data)
}

/** `dropped` counts the files that could not be decoded. */
type ReadImagesResult = { images: ChatImage[]; dropped: number }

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
