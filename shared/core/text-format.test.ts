import { describe, expect, it } from 'vite-plus/test'
import { dominantLineEnding, splitFrontmatter, stripBom, stripFrontmatter } from './text-format.js'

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

describe('splitFrontmatter', () => {
  it('separates the block from the markdown that follows it', () => {
    expect(splitFrontmatter('---\nname: x\n---\n\n# Title\n')).toEqual({
      head: 'name: x',
      body: '# Title',
    })
  })

  it('answers the whole file as the body when there is no block', () => {
    expect(splitFrontmatter('# Title\r\n')).toEqual({ head: '', body: '# Title\n' })
    expect(splitFrontmatter('---\nname: x\n# no closing rule')).toEqual({
      head: '',
      body: '---\nname: x\n# no closing rule',
    })
  })

  it('reports an empty body for a block with nothing under it', () => {
    expect(stripFrontmatter('---\nname: x\n---\n')).toBe('')
  })
})
