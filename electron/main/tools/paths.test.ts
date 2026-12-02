import { describe, expect, it } from 'vite-plus/test'
import { gitBashDrivePath } from './paths.js'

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
