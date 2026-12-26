const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

const startsWith = (buffer: Uint8Array, signature: readonly number[]): boolean => {
  if (buffer.length < signature.length) {
    return false
  }

  for (let index = 0; index < signature.length; index += 1) {
    if (buffer[index] !== signature[index]) {
      return false
    }
  }

  return true
}

const asciiAt = (buffer: Uint8Array, offset: number, text: string): boolean => {
  if (offset + text.length > buffer.length) {
    return false
  }

  for (let index = 0; index < text.length; index += 1) {
    if (buffer[offset + index] !== text.charCodeAt(index)) {
      return false
    }
  }

  return true
}

const readUint16LE = (buffer: Uint8Array, offset: number): number =>
  (buffer[offset] ?? 0) + ((buffer[offset + 1] ?? 0) << 8)

const readUint16BE = (buffer: Uint8Array, offset: number): number =>
  ((buffer[offset] ?? 0) << 8) + (buffer[offset + 1] ?? 0)

const readUint32LE = (buffer: Uint8Array, offset: number): number =>
  ((buffer[offset] ?? 0) |
    ((buffer[offset + 1] ?? 0) << 8) |
    ((buffer[offset + 2] ?? 0) << 16) |
    ((buffer[offset + 3] ?? 0) << 24)) >>>
  0

const readUint32BE = (buffer: Uint8Array, offset: number): number =>
  (((buffer[offset] ?? 0) << 24) |
    ((buffer[offset + 1] ?? 0) << 16) |
    ((buffer[offset + 2] ?? 0) << 8) |
    (buffer[offset + 3] ?? 0)) >>>
  0

const isPngHeader = (buffer: Uint8Array): boolean =>
  buffer.length >= 16 &&
  readUint32BE(buffer, pngSignature.length) === 13 &&
  asciiAt(buffer, 12, 'IHDR')

const isAnimatedPng = (buffer: Uint8Array): boolean => {
  let offset = pngSignature.length

  while (offset + 8 <= buffer.length) {
    const chunkLength = readUint32BE(buffer, offset)
    const chunkTypeOffset = offset + 4

    if (asciiAt(buffer, chunkTypeOffset, 'acTL')) {
      return true
    }

    if (asciiAt(buffer, chunkTypeOffset, 'IDAT')) {
      return false
    }

    const nextOffset = offset + 8 + chunkLength + 4

    if (nextOffset <= offset || nextOffset > buffer.length) {
      return false
    }

    offset = nextOffset
  }

  return false
}

const isBmp = (buffer: Uint8Array): boolean => {
  if (buffer.length < 26) {
    return false
  }

  const declaredFileSize = readUint32LE(buffer, 2)
  const pixelDataOffset = readUint32LE(buffer, 10)
  const dibHeaderSize = readUint32LE(buffer, 14)

  if (declaredFileSize !== 0 && declaredFileSize < 26) {
    return false
  }

  if (pixelDataOffset < 14 + dibHeaderSize) {
    return false
  }

  if (declaredFileSize !== 0 && pixelDataOffset >= declaredFileSize) {
    return false
  }

  let colorPlanes: number
  let bitsPerPixel: number

  if (dibHeaderSize === 12) {
    colorPlanes = readUint16LE(buffer, 22)
    bitsPerPixel = readUint16LE(buffer, 24)
  } else if (dibHeaderSize >= 40 && dibHeaderSize <= 124) {
    if (buffer.length < 30) {
      return false
    }

    colorPlanes = readUint16LE(buffer, 26)
    bitsPerPixel = readUint16LE(buffer, 28)
  } else {
    return false
  }

  return colorPlanes === 1 && [1, 4, 8, 16, 24, 32].includes(bitsPerPixel)
}

/** Detects image MIME type from magic bytes; rejects APNG and JPEG-LS. */
export const detectImageFormat = (buffer: Uint8Array): string | undefined => {
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return buffer[3] === 0xf7 ? undefined : 'image/jpeg'
  }

  if (startsWith(buffer, pngSignature)) {
    return isPngHeader(buffer) && !isAnimatedPng(buffer) ? 'image/png' : undefined
  }

  if (asciiAt(buffer, 0, 'GIF87a') || asciiAt(buffer, 0, 'GIF89a')) {
    return 'image/gif'
  }

  if (asciiAt(buffer, 0, 'RIFF') && asciiAt(buffer, 8, 'WEBP')) {
    return 'image/webp'
  }

  if (asciiAt(buffer, 0, 'BM') && isBmp(buffer)) {
    return 'image/bmp'
  }

  return undefined
}

/** Reads width and height from image headers without full decoding; undefined when unreadable. */
export const imageDimensions = (
  bytes: Uint8Array,
  mimeType: string,
): { readonly width: number; readonly height: number } | undefined => {
  switch (mimeType) {
    case 'image/png':
      return bytes.length < 24
        ? undefined
        : { width: readUint32BE(bytes, 16), height: readUint32BE(bytes, 20) }
    case 'image/gif':
      return bytes.length < 10
        ? undefined
        : { width: readUint16LE(bytes, 6), height: readUint16LE(bytes, 8) }
    case 'image/webp':
      if (bytes.length < 30) {
        return undefined
      }

      if (asciiAt(bytes, 12, 'VP8 ')) {
        return {
          width: readUint16LE(bytes, 26) & 0x3fff,
          height: readUint16LE(bytes, 28) & 0x3fff,
        }
      }

      if (asciiAt(bytes, 12, 'VP8L')) {
        const bits = readUint32LE(bytes, 21)

        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
      }

      if (asciiAt(bytes, 12, 'VP8X')) {
        const uint24 = (offset: number) =>
          readUint16LE(bytes, offset) + ((bytes[offset + 2] ?? 0) << 16)

        return { width: uint24(24) + 1, height: uint24(27) + 1 }
      }

      return undefined
    case 'image/jpeg':
      for (let offset = 2; offset + 9 <= bytes.length;) {
        if (bytes[offset] !== 0xff) {
          return undefined
        }

        const marker = bytes[offset + 1]!

        if (marker === 0xff) {
          offset += 1
          continue
        }

        if (
          marker >= 0xc0 &&
          marker <= 0xcf &&
          marker !== 0xc4 &&
          marker !== 0xc8 &&
          marker !== 0xcc
        ) {
          return {
            width: readUint16BE(bytes, offset + 7),
            height: readUint16BE(bytes, offset + 5),
          }
        }

        offset += 2 + readUint16BE(bytes, offset + 2)
      }

      return undefined
    default:
      return undefined
  }
}

const isExifHeader = (bytes: Uint8Array, offset: number): boolean =>
  asciiAt(bytes, offset, 'Exif') && bytes[offset + 4] === 0 && bytes[offset + 5] === 0

const tiffStart = (bytes: Uint8Array): number => {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let offset = 2; offset + 4 <= bytes.length;) {
      if (bytes[offset] !== 0xff) {
        return -1
      }

      const marker = bytes[offset + 1]!

      if (marker === 0xff) {
        offset += 1
        continue
      }

      if (marker === 0xe1 && isExifHeader(bytes, offset + 4)) {
        return offset + 10
      }

      offset += 2 + readUint16BE(bytes, offset + 2)
    }

    return -1
  }

  if (asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP')) {
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const size = readUint32LE(bytes, offset + 4)

      if (asciiAt(bytes, offset, 'EXIF')) {
        return isExifHeader(bytes, offset + 8) ? offset + 14 : offset + 8
      }

      // RIFF chunks are padded to an even byte boundary.
      offset += 8 + size + (size % 2)
    }
  }

  return -1
}

/** Reads JPEG/WebP EXIF orientation tag (1-8); returns 1 when absent or unreadable. */
export const exifOrientation = (bytes: Uint8Array): number => {
  const tiff = tiffStart(bytes)

  if (tiff < 0 || tiff + 8 > bytes.length) {
    return 1
  }

  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49
  const u16 = (at: number) => (little ? readUint16LE(bytes, at) : readUint16BE(bytes, at))
  const u32 = (at: number) => (little ? readUint32LE(bytes, at) : readUint32BE(bytes, at))
  const directory = tiff + u32(tiff + 4)

  if (directory + 2 > bytes.length) {
    return 1
  }

  const entries = u16(directory)

  for (let index = 0; index < entries; index += 1) {
    const entry = directory + 2 + index * 12

    if (entry + 12 > bytes.length) {
      return 1
    }

    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8)

      return value >= 1 && value <= 8 ? value : 1
    }
  }

  return 1
}
