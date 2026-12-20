import { describe, expect, it } from 'vite-plus/test'
import { decodeWslOutput } from './wsl.js'

describe('decodeWslOutput', () => {
  it('decodes UTF-16LE output from wsl.exe itself', () => {
    const encoded = Buffer.from('Ubuntu\r\nDebian\r\n', 'utf16le')

    expect(decodeWslOutput(encoded)).toBe('Ubuntu\r\nDebian\r\n')
  })

  it('decodes a UTF-16LE BOM message and strips NULs', () => {
    const withBom = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('no distribution', 'utf16le'),
    ])

    expect(decodeWslOutput(withBom)).toBe('no distribution')
  })

  it('keeps UTF-8 output from commands inside the distro', () => {
    expect(decodeWslOutput(Buffer.from('x86_64\n', 'utf8'))).toBe('x86_64\n')
    expect(decodeWslOutput(Buffer.from('目录 中文\n', 'utf8'))).toBe('目录 中文\n')
  })

  it('returns an empty string for empty input', () => {
    expect(decodeWslOutput(Buffer.alloc(0))).toBe('')
  })
})
