import { describe, expect, it } from 'vite-plus/test'
import { capMiddleText, formatByteSize, truncateText } from './text.js'

describe('formatByteSize', () => {
  it('keeps whole bytes below a kilobyte', () => {
    expect(formatByteSize(0)).toBe('0 B')
    expect(formatByteSize(512)).toBe('512 B')
  })

  it('shows one decimal while the number stays narrow', () => {
    expect(formatByteSize(1536)).toBe('1.5 KB')
    expect(formatByteSize(1.5 * 1024 * 1024)).toBe('1.5 MB')
  })

  it('rounds once the number is wide enough', () => {
    expect(formatByteSize(512 * 1024)).toBe('512 KB')
    expect(formatByteSize(12.4 * 1024 * 1024)).toBe('12 MB')
  })
})

describe('code-point text slicing', () => {
  it('cuts without splitting surrogate pairs', () => {
    expect(truncateText('a😀b😀c', 3)).toBe('a😀b')
    expect(truncateText('hello', 10)).toBe('hello')
  })

  it('caps the middle at code-point boundaries with exact omitted count', () => {
    const result = capMiddleText('😀😀😀😀😀😀', 4, 2, (n) => `[${n}]`)

    expect(result).toBe('😀😀\n\n[2]\n\n😀😀')
  })
})
