import type { ImageLimits, PreparedImage } from './limits.js'
import { detectImageFormat } from './detect.js'
import { base64Length, INLINE_IMAGE_TYPES } from './limits.js'

export type ImageSize = { readonly width: number; readonly height: number }

export type ImageEncoder = {
  shrink(size: ImageSize): void
  png(): Uint8Array | undefined
  jpeg(quality: number): Uint8Array | undefined
}

const jpegQualities = [80, 70, 55, 40]

const smaller = (size: ImageSize): ImageSize => ({
  width: Math.max(1, Math.floor(size.width * 0.75)),
  height: Math.max(1, Math.floor(size.height * 0.75)),
})

const encodeWithin = (
  encoder: ImageEncoder,
  maxBytes: number,
  jpegFirst: boolean,
): { readonly data: string; readonly mimeType: string } | undefined => {
  const png = { mimeType: 'image/png', encode: () => encoder.png() }
  const jpegs = jpegQualities.map((quality) => ({
    mimeType: 'image/jpeg',
    encode: () => encoder.jpeg(quality),
  }))
  const order = jpegFirst ? [...jpegs, png] : [png, ...jpegs]

  for (const candidate of order) {
    const bytes = candidate.encode()

    if (bytes !== undefined && base64Length(bytes.byteLength) <= maxBytes) {
      return { data: Buffer.from(bytes).toString('base64'), mimeType: candidate.mimeType }
    }
  }

  return undefined
}

/** True when bytes match declared inline MIME, are upright, and fit the base64 byte cap. */
export const mayReturnAsIs = (
  bytes: Uint8Array,
  mimeType: string,
  orientation: number,
  limits: ImageLimits,
): boolean =>
  INLINE_IMAGE_TYPES.has(mimeType) &&
  detectImageFormat(bytes) === mimeType &&
  orientation === 1 &&
  base64Length(bytes.byteLength) <= limits.maxBytes

export const withinLimits = (size: ImageSize, limits: ImageLimits): boolean =>
  size.width <= limits.maxWidth && size.height <= limits.maxHeight

export const fittedSize = (size: ImageSize, limits: ImageLimits): ImageSize => {
  const scale = Math.min(1, limits.maxWidth / size.width, limits.maxHeight / size.height)

  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  }
}

export const encodeToFit = (
  encoder: ImageEncoder,
  from: ImageSize,
  first: ImageSize,
  mimeType: string,
  maxBytes: number,
): PreparedImage | undefined => {
  const jpegFirst = mimeType === 'image/jpeg'

  for (let size = first; ; size = smaller(size)) {
    if (size !== first) {
      encoder.shrink(size)
    }

    const encoded = encodeWithin(encoder, maxBytes, jpegFirst)

    if (encoded !== undefined) {
      const resized =
        size.width === from.width && size.height === from.height
          ? {}
          : { resized: { from, to: size } }
      const converted = encoded.mimeType === mimeType ? {} : { convertedFrom: mimeType }

      return { ...encoded, ...converted, ...resized }
    }

    if (size.width === 1 && size.height === 1) {
      return undefined
    }
  }
}
