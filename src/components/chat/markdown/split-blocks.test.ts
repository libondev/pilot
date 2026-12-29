import { describe, expect, it } from 'vite-plus/test'
import { splitStreamingMarkdown, STREAM_BLOCK_THRESHOLD } from './split-blocks.js'

describe('splitStreamingMarkdown', () => {
  it('keeps short markdown intact', () => {
    const text = 'First paragraph.\n\nSecond paragraph.'

    expect(splitStreamingMarkdown(text)).toEqual({ frozen: [], tail: text })
  })

  it('freezes completed prose blocks and keeps the last block as tail', () => {
    const first = 'A'.repeat(STREAM_BLOCK_THRESHOLD)
    const second = 'Second paragraph.'
    const third = 'Trailing paragraph'
    const result = splitStreamingMarkdown(`${first}\n\n${second}\n\n${third}`)

    expect(result.frozen).toEqual([first, second])
    expect(result.tail).toBe(third)
  })

  it('does not split inside fenced code blocks containing blank lines', () => {
    const intro = 'Intro '.repeat(400).trim()
    const code = ['```ts', 'const a = 1', '', 'const b = 2', '```'].join('\n')
    const tail = 'After code'
    const result = splitStreamingMarkdown(`${intro}\n\n${code}\n\n${tail}`)

    expect(result.frozen).toEqual([intro, code])
    expect(result.tail).toBe(tail)
  })

  it('matches fence character and length when closing nested fences', () => {
    const intro = 'Intro '.repeat(400).trim()
    const outer = ['````md', '```js', '', 'const x = 1', '```', '', '````'].join('\n')
    const tail = 'Done'
    const result = splitStreamingMarkdown(`${intro}\n\n${outer}\n\n${tail}`)

    expect(result.frozen).toEqual([intro, outer])
    expect(result.tail).toBe(tail)
  })

  it('does not split inside display math blocks containing blank lines', () => {
    const intro = 'Intro '.repeat(400).trim()
    const math = ['$$', 'a = 1', '', 'b = 2', '$$'].join('\n')
    const tail = 'Summary'
    const result = splitStreamingMarkdown(`${intro}\n\n${math}\n\n${tail}`)

    expect(result.frozen).toEqual([intro, math])
    expect(result.tail).toBe(tail)
  })

  it('keeps an unclosed trailing code fence in tail', () => {
    const intro = 'Intro '.repeat(400).trim()
    const openCode = ['```ts', 'const a = 1', '', 'const b = 2'].join('\n')
    const result = splitStreamingMarkdown(`${intro}\n\n${openCode}`)

    expect(result.frozen).toEqual([intro])
    expect(result.tail).toBe(openCode)
  })
})
