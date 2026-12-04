import { describe, expect, it } from 'vite-plus/test'
import { formatByteSize } from './text.js'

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
