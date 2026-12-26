export type ImageLimits = {
  /** Pixels. Default 2000. */
  readonly maxWidth: number
  /** Pixels. Default 2000. */
  readonly maxHeight: number
  /** Bytes of base64. Default 4.5 MiB, leaving headroom below Anthropic's 5 MB cap. */
  readonly maxBytes: number
}

export const DEFAULT_IMAGE_LIMITS: ImageLimits = {
  maxWidth: 2000,
  maxHeight: 2000,
  maxBytes: 4.5 * 1024 * 1024,
}

/** Formats every provider accepts inline; others such as BMP must be converted. */
export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

export type PreparedImage = {
  readonly data: string
  readonly mimeType: string
  readonly resized?: {
    readonly from: { readonly width: number; readonly height: number }
    readonly to: { readonly width: number; readonly height: number }
  }
  readonly convertedFrom?: string
}

export type ImageProcessor = {
  prepare(
    bytes: Uint8Array,
    mimeType: string,
    limits: ImageLimits,
  ): Promise<PreparedImage | undefined>
}

export type ModelImageResizeLike = {
  readonly inputLimits?: {
    readonly images?: {
      readonly resize?: {
        readonly maxWidth?: number
        readonly maxHeight?: number
        readonly maxBytes?: number
      }
    }
  }
}

export const resolveImageLimits = (model?: ModelImageResizeLike): ImageLimits => {
  const resize = model?.inputLimits?.images?.resize

  return {
    maxWidth: resize?.maxWidth ?? DEFAULT_IMAGE_LIMITS.maxWidth,
    maxHeight: resize?.maxHeight ?? DEFAULT_IMAGE_LIMITS.maxHeight,
    maxBytes: resize?.maxBytes ?? DEFAULT_IMAGE_LIMITS.maxBytes,
  }
}

export const preparedNotes = (image: PreparedImage): string[] => {
  const notes: string[] = []

  if (image.convertedFrom !== undefined) {
    notes.push(`Converted from ${image.convertedFrom} to ${image.mimeType}.`)
  }

  if (image.resized !== undefined) {
    const { from, to } = image.resized
    const scale = (from.width / to.width).toFixed(2)
    notes.push(
      `Resized from ${from.width}x${from.height} to ${to.width}x${to.height}. Multiply coordinates by ${scale} to map them to the original.`,
    )
  }

  return notes
}

export const base64Length = (byteLength: number): number => Math.ceil(byteLength / 3) * 4
