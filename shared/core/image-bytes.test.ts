import { describe, expect, it } from 'vite-plus/test'
import { detectImageMimeType, imageMimeTypeOf, inlineImageOf } from './image-bytes.js'

describe('detectImageMimeType', () => {
  it('identifies supported image headers strictly from magic bytes', () => {
    expect(
      detectImageMimeType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe('image/png')
    expect(detectImageMimeType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(detectImageMimeType(Buffer.from('GIF89a'))).toBe('image/gif')
    expect(detectImageMimeType(Buffer.from('RIFF\x00\x00\x00\x00WEBP'))).toBe('image/webp')
  })

  it('rejects non-image bytes instead of guessing PNG', () => {
    expect(detectImageMimeType(Buffer.from('hello world'))).toBeUndefined()
    expect(detectImageMimeType(new Uint8Array())).toBeUndefined()
  })
})

describe('imageMimeTypeOf', () => {
  it('reads the type from the bytes it can see', () => {
    expect(imageMimeTypeOf('/9j/4AAQSkZJRg')).toBe('image/jpeg')
    expect(imageMimeTypeOf('UklGRiIAAABXRUJQVlA4')).toBe('image/webp')
    expect(imageMimeTypeOf('R0lGODlhAQABAIAAAAAA')).toBe('image/gif')
  })

  it('falls back to PNG, which is what an unknown head is most often', () => {
    expect(imageMimeTypeOf('iVBORw0KGgoAAAANSUhEUg')).toBe('image/png')
  })
})

describe('inlineImageOf', () => {
  it('reads a data URI and the type it declares', () => {
    expect(inlineImageOf('data:image/webp;base64,UklGRiIAAABXRUJQVlA4')).toEqual({
      mimeType: 'image/webp',
      data: 'UklGRiIAAABXRUJQVlA4',
    })
  })

  it('reads bare base64 and drops the whitespace around it', () => {
    expect(inlineImageOf('iVBORw0K\nGgoAAAANSUhEUg')).toEqual({ data: 'iVBORw0KGgoAAAANSUhEUg' })
  })

  it('has nothing for an empty value', () => {
    expect(inlineImageOf('')).toBeUndefined()
    expect(inlineImageOf(undefined)).toBeUndefined()
  })
})
