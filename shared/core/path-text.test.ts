import { describe, expect, it } from 'vite-plus/test'
import {
  gitBashDrivePath,
  isAbsolutePath,
  isDrivePath,
  isUncPath,
  pathDepthOf,
  pathKeyOf,
  pathSegmentsOf,
  toPosixPath,
} from './path-text.js'

describe('toPosixPath', () => {
  it('changes only the separator', () => {
    expect(toPosixPath('E:\\work\\a.ts')).toBe('E:/work/a.ts')
    expect(toPosixPath('//server/share/a.ts')).toBe('//server/share/a.ts')
  })
})

describe('pathSegmentsOf', () => {
  it('drops empty segments from either separator family', () => {
    expect(pathSegmentsOf('//server/share/')).toEqual(['server', 'share'])
    expect(pathSegmentsOf('src\\chat//a.ts')).toEqual(['src', 'chat', 'a.ts'])
  })
})

describe('isDrivePath', () => {
  it('accepts a drive with either separator and rejects a scheme', () => {
    expect(isDrivePath('C:\\work')).toBe(true)
    expect(isDrivePath('e:/work')).toBe(true)
    expect(isDrivePath('https://example.com')).toBe(false)
  })
})

describe('isUncPath', () => {
  it('accepts only the backslash spelling', () => {
    expect(isUncPath('\\\\server\\share\\a.ts')).toBe(true)
    expect(isUncPath('//server/share/a.ts')).toBe(false)
  })
})

describe('isAbsolutePath', () => {
  it('covers a drive, a UNC share and a leading slash', () => {
    expect(isAbsolutePath('C:\\work')).toBe(true)
    expect(isAbsolutePath('\\\\server\\share')).toBe(true)
    expect(isAbsolutePath('/home/me')).toBe(true)
    expect(isAbsolutePath('src/app.ts')).toBe(false)
  })
})

describe('gitBashDrivePath', () => {
  it('reads a one-letter first segment as a drive', () => {
    expect(gitBashDrivePath('/e/_SOURCES/pxd')).toBe('E:\\_SOURCES\\pxd')
    expect(gitBashDrivePath('/e/')).toBe('E:\\')
    expect(gitBashDrivePath('/e')).toBe('E:\\')
    expect(gitBashDrivePath('/cygdrive/d/src')).toBe('D:\\src')
  })

  it('leaves every other path alone', () => {
    expect(gitBashDrivePath('/tmp/tree.patch')).toBeNull()
    expect(gitBashDrivePath('/usr/bin')).toBeNull()
    expect(gitBashDrivePath('E:/src')).toBeNull()
    expect(gitBashDrivePath('src/app.ts')).toBeNull()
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
