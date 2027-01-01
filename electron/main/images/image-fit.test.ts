import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vite-plus/test'
import { unpackedAsarPath } from '../../../shared/core/path-text.js'
import { detectImageFormat, exifOrientation, imageDimensions } from './detect.js'
import { DEFAULT_IMAGE_LIMITS, fitChatImages, fitImage } from './index.js'
import { installedPiImages } from './pi-images.js'
import { threadedImages } from './thread.js'

const crcTable = (() => {
  const table = new Uint32Array(256)

  for (let n = 0; n < 256; n += 1) {
    let c = n

    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }

    table[n] = c >>> 0
  }

  return table
})()

const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff

  for (const byte of bytes) {
    c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
  }

  return (c ^ 0xffffffff) >>> 0
}

const pngChunk = (type: string, data: Uint8Array): Buffer => {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write(type, 4, 'ascii')
  Buffer.from(data).copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length)

  return chunk
}

const makePng = (width: number, height: number): Buffer => {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2

  const stride = 1 + width * 3
  const raw = Buffer.alloc(stride * height)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = y * stride + 1 + x * 3
      raw[offset] = (x * 7) % 256
      raw[offset + 1] = (y * 13) % 256
      raw[offset + 2] = ((x + y) * 19) % 256
    }
  }

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', new Uint8Array(0)),
  ])
}

const makeBmp24 = (width: number, height: number): Buffer => {
  const rowSize = Math.ceil((width * 3) / 4) * 4
  const pixelBytes = rowSize * height
  const totalSize = 54 + pixelBytes
  const buffer = Buffer.alloc(totalSize)

  buffer.write('BM', 0, 'ascii')
  buffer.writeUInt32LE(totalSize, 2)
  buffer.writeUInt32LE(54, 10)
  buffer.writeUInt32LE(40, 14)
  buffer.writeInt32LE(width, 18)
  buffer.writeInt32LE(height, 22)
  buffer.writeUInt16LE(1, 26)
  buffer.writeUInt16LE(24, 28)
  buffer.writeUInt32LE(pixelBytes, 34)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = 54 + y * rowSize + x * 3
      buffer[at] = 255
      buffer[at + 1] = 128
      buffer[at + 2] = 64
    }
  }

  return buffer
}

const makeJpegWithExifOrientation = (orientation: number): Buffer => {
  // Minimal JPEG SOI + APP1 Exif (little-endian TIFF with tag 0x0112)
  const exif = Buffer.from([
    0x45,
    0x78,
    0x69,
    0x66,
    0x00,
    0x00,
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    orientation,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ])
  const app1 = Buffer.alloc(4 + exif.length)
  app1[0] = 0xff
  app1[1] = 0xe1
  app1.writeUInt16BE(2 + exif.length, 2)
  exif.copy(app1, 4)

  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xd9])])
}

describe('image format detection and metadata', () => {
  it('detects supported formats and rejects APNG', () => {
    const png = makePng(2, 2)
    expect(detectImageFormat(png)).toBe('image/png')
    expect(imageDimensions(png, 'image/png')).toEqual({ width: 2, height: 2 })

    const bmp = makeBmp24(2, 2)
    expect(detectImageFormat(bmp)).toBe('image/bmp')

    // Insert acTL chunk before IDAT to mimic an animated PNG.
    const apng = Buffer.concat([
      png.subarray(0, 33),
      pngChunk('acTL', Buffer.alloc(8)),
      png.subarray(33),
    ])
    expect(detectImageFormat(apng)).toBeUndefined()
  })

  it('reads EXIF orientation from JPEG APP1 and defaults to 1', () => {
    expect(exifOrientation(makeJpegWithExifOrientation(6))).toBe(6)
    expect(exifOrientation(makePng(2, 2))).toBe(1)
  })

  it('rewrites packaged app.asar paths for worker and wasm assets', () => {
    expect(unpackedAsarPath('/app/resources/app.asar/dist-electron/image-worker/index.js')).toBe(
      '/app/resources/app.asar.unpacked/dist-electron/image-worker/index.js',
    )
  })
})

describe('pi-images fitting pipeline', () => {
  it('passes valid small PNGs through unchanged and reports resized coordinates', async () => {
    const processor = installedPiImages({ kind: 'idle', ms: 200 })
    const small = makePng(4, 4)
    const untouched = await fitImage(small, 'image/png', DEFAULT_IMAGE_LIMITS, processor)

    expect(untouched.kind).toBe('fitted')

    if (untouched.kind === 'fitted') {
      expect(untouched.image.data).toBe(small.toString('base64'))
      expect(untouched.image.mimeType).toBe('image/png')
      expect(untouched.notes).toEqual([])
    }

    const large = makePng(32, 32)
    const resized = await fitImage(
      large,
      'image/png',
      { maxWidth: 16, maxHeight: 16, maxBytes: DEFAULT_IMAGE_LIMITS.maxBytes },
      processor,
    )

    expect(resized.kind).toBe('fitted')

    if (resized.kind === 'fitted') {
      const outBytes = Buffer.from(resized.image.data, 'base64')
      expect(imageDimensions(outBytes, resized.image.mimeType)).toEqual({ width: 16, height: 16 })
      expect(resized.notes).toEqual([
        'Resized from 32x32 to 16x16. Multiply coordinates by 2.00 to map them to the original.',
      ])
    }
  })

  it('converts BMP to PNG and overrides misleading declared MIME types', async () => {
    const processor = installedPiImages({ kind: 'idle', ms: 200 })
    const bmp = makeBmp24(2, 2)
    const converted = await fitImage(bmp, 'image/bmp', DEFAULT_IMAGE_LIMITS, processor)

    expect(converted.kind).toBe('fitted')

    if (converted.kind === 'fitted') {
      expect(converted.image.mimeType).toBe('image/png')
      expect(detectImageFormat(Buffer.from(converted.image.data, 'base64'))).toBe('image/png')
      expect(converted.notes).toContain('Converted from image/bmp to image/png.')
    }

    const png = makePng(4, 4)
    const misdeclared = await fitImage(png, 'image/jpeg', DEFAULT_IMAGE_LIMITS, processor)
    expect(misdeclared.kind).toBe('fitted')

    if (misdeclared.kind === 'fitted') {
      expect(misdeclared.image.mimeType).toBe('image/png')
    }
  })

  it('reduces quality and dimensions under a tight maxBytes cap and omits corrupt payloads', async () => {
    const processor = installedPiImages({ kind: 'idle', ms: 200 })
    const noisy = makePng(64, 64)
    const shrunk = await fitImage(
      noisy,
      'image/png',
      { maxWidth: 64, maxHeight: 64, maxBytes: 1200 },
      processor,
    )

    expect(shrunk.kind).toBe('fitted')

    if (shrunk.kind === 'fitted') {
      expect(shrunk.image.data.length).toBeLessThanOrEqual(1200)
    }

    const corrupt = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
    const omitted = await fitImage(corrupt, 'image/png', DEFAULT_IMAGE_LIMITS, processor)
    expect(omitted.kind).toBe('omitted')

    const badChat = await fitChatImages(
      [{ data: 'not!base64', mimeType: 'image/png', name: 'bad.png' }],
      DEFAULT_IMAGE_LIMITS,
      processor,
    )
    expect(badChat.images).toEqual([])
    expect(badChat.notes).toHaveLength(1)
  })

  it('runs fitting in a worker thread when available', async () => {
    const workerUrl = new URL('./pi-images-worker.ts', import.meta.url)
    const processor = threadedImages(workerUrl, 500, async () =>
      installedPiImages({ kind: 'idle', ms: 200 }),
    )
    const bmp = makeBmp24(2, 2)
    const fitted = await fitImage(bmp, 'image/bmp', DEFAULT_IMAGE_LIMITS, processor)

    expect(fitted.kind).toBe('fitted')

    if (fitted.kind === 'fitted') {
      expect(fitted.image.mimeType).toBe('image/png')
    }
  })
})
