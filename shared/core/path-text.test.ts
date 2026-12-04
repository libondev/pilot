import { describe, expect, it } from 'vite-plus/test'
import { pathDepthOf, pathKeyOf, toPosixPath } from './path-text.js'

describe('toPosixPath', () => {
  it('changes only the separator', () => {
    expect(toPosixPath('E:\\work\\a.ts')).toBe('E:/work/a.ts')
    expect(toPosixPath('//server/share/a.ts')).toBe('//server/share/a.ts')
  })
})

describe('pathKeyOf', () => {
  it('makes two spellings of one path compare equal', () => {
    expect(pathKeyOf('E:\\Work\\A.ts')).toBe(pathKeyOf('e:/work/a.ts'))
  })
})

describe('pathDepthOf', () => {
  it('counts segments without leading, trailing or repeated separators', () => {
    expect(pathDepthOf('src/chat/a.ts')).toBe(3)
    expect(pathDepthOf('/src//chat/')).toBe(2)
  })
})
