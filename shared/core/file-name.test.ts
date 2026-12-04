import { describe, expect, it } from 'vite-plus/test'
import { fileNameOf } from './file-name.js'

describe('fileNameOf', () => {
  it('names the last segment whichever separator it follows', () => {
    expect(fileNameOf('src/chat/a.ts')).toBe('a.ts')
    expect(fileNameOf('E:\\work\\pilot\\a.ts')).toBe('a.ts')
  })

  it('ignores a trailing separator', () => {
    expect(fileNameOf('E:\\work\\pilot\\')).toBe('pilot')
    expect(fileNameOf('//server/share/')).toBe('share')
  })

  it('has no name for an empty path', () => {
    expect(fileNameOf('')).toBe('')
  })
})
