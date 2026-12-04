import { describe, expect, it } from 'vite-plus/test'
import { inlineLinkHref } from './inline-link.js'

const opens = [
  'https://example.com/a?b=c#d',
  'http://localhost:5173/path',
  'D:\\Users\\Downloads\\tool-test\\FINAL-REPORT.md',
  'C:/Users/me/report.md',
  'D:\\Users\\My Files\\report.md',
  '\\\\server\\share\\report.md',
  'src/components/chat/markdown/MarkdownCode.vue',
  './src/a.ts',
  '../src/a.ts',
  'src\\components\\a.ts',
  'src/.env',
]

const stays = [
  'npm install',
  'console.log',
  'Math.max',
  'Array.prototype.map',
  'TODO',
  'report.md',
  'package.json',
  'README.md',
  'src/*.ts',
  'a/b',
  'GET /api/users.json',
  'example.com',
]

describe('inlineLinkHref', () => {
  for (const code of opens) {
    it(`links ${code}`, () => {
      expect(inlineLinkHref(code)).toBe(code)
    })
  }

  for (const code of stays) {
    it(`leaves ${code} alone`, () => {
      expect(inlineLinkHref(code)).toBe('')
    })
  }

  it('drops a location from the opened file', () => {
    expect(inlineLinkHref('src/a.ts:42')).toBe('src/a.ts')
    expect(inlineLinkHref('D:\\src\\a.ts:12:3')).toBe('D:\\src\\a.ts')
  })

  it('keeps a file URL as the href', () => {
    expect(inlineLinkHref('file:///C:/Users/me/report.md')).toBe('file:///C:/Users/me/report.md')
    expect(inlineLinkHref('file:///home/me/report.md')).toBe('file:///home/me/report.md')
    expect(inlineLinkHref('file://server/share/report.md')).toBe('file://server/share/report.md')
  })

  it('drops a location from a file URL', () => {
    expect(inlineLinkHref('file:///C:/Users/me/report.md:12')).toBe('file:///C:/Users/me/report.md')
  })

  it('links a span with surrounding whitespace by its trimmed text', () => {
    expect(inlineLinkHref('  D:\\src\\a.md  ')).toBe('D:\\src\\a.md')
  })
})
