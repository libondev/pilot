import { describe, expect, it } from 'vite-plus/test'
import { imageMimeTypeOf, inlineImageOf } from './image-bytes.js'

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
