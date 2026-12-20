import { DOMParser } from 'linkedom'
import { describe, expect, it } from 'vite-plus/test'
import { clipboardImages, isAttachableImage } from './attachments.js'

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

Object.assign(globalThis, { DOMParser })

const clipboardOf = (input: { html?: string; items?: readonly File[]; files?: readonly File[] }) =>
  ({
    items: (input.items ?? []).map((file) => ({ kind: 'file', getAsFile: () => file })),
    files: input.files ?? [],
    getData: (type: string) => (type === 'text/html' ? (input.html ?? '') : ''),
  }) as unknown as DataTransfer

describe('clipboardImages', () => {
  it('reads a data-url image copied as HTML markup', () => {
    const result = clipboardImages(
      clipboardOf({
        html: `<html><body><meta charset="utf-8"><img src="data:image/png;base64,${png}" alt=""></body></html>`,
      }),
    )

    expect(result.files).toHaveLength(1)
    expect(result.files[0]?.type).toBe('image/png')
    expect(result.files[0]?.size).toBeGreaterThan(0)
    expect(result.urls).toEqual([])
    expect(result.unreadable).toBe(0)
  })

  it('returns remote image urls from copied markup', () => {
    const result = clipboardImages(
      clipboardOf({
        html: '<html><body><p><img src="https://example.com/a.png" alt=""></p></body></html>',
      }),
    )

    expect(result.files).toEqual([])
    expect(result.urls).toEqual(['https://example.com/a.png'])
    expect(result.unreadable).toBe(0)
  })

  it('leaves markup that carries text to the editor as text', () => {
    const result = clipboardImages(
      clipboardOf({
        html: '<html><body>hello <img src="https://example.com/a.png" alt=""></body></html>',
      }),
    )

    expect(result).toEqual({ files: [], urls: [], unreadable: 0 })
  })

  it('accepts a clipboard image whose MIME is missing when its filename names it', () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: '' })

    expect(isAttachableImage(file)).toBe(true)
    expect(clipboardImages(clipboardOf({ items: [file] })).files).toEqual([file])
  })
})
