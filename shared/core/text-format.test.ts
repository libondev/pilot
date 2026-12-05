import { describe, expect, it } from 'vite-plus/test'
import { dominantLineEnding, stripBom } from './text-format.js'

describe('stripBom', () => {
  it('drops one leading BOM and leaves the rest alone', () => {
    expect(stripBom('\ufeff{"a":1}')).toBe('{"a":1}')
    expect(stripBom('\ufeff\ufeffa')).toBe('\ufeffa')
  })

  it('leaves a file without one untouched', () => {
    expect(stripBom('a')).toBe('a')
    expect(stripBom('')).toBe('')
  })
})

describe('dominantLineEnding', () => {
  it('picks the ending most breaks use', () => {
    expect(dominantLineEnding('a\nb\nc\r\nd\n')).toBe('\n')
    expect(dominantLineEnding('a\r\nb\r\nc\nd\r\n')).toBe('\r\n')
  })

  it('prefers CRLF on a tie', () => {
    expect(dominantLineEnding('a\r\nb\n')).toBe('\r\n')
  })

  it('answers LF for text without a break', () => {
    expect(dominantLineEnding('a\rb')).toBe('\n')
  })
})
