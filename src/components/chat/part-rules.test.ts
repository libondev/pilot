import type { ChatPart, ChatPicture, ChatSource } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { generateImageName } from '../../../shared/tools/generate-image.js'
import { groupParts, mediaOf, sourcesOfParts } from './part-rules.js'

const source = (url: string): ChatSource => ({ title: url, url })

const tool = (id: string, name: string, images?: ChatPicture[]): ChatPart => ({
  id,
  type: 'tool',
  name,
  input: '{}',
  output: 'ok',
  ...(images ? { images } : {}),
})

const picture = (id: string): ChatPicture => ({ id, mimeType: 'image/png' })

const search = (id: string, sources: ChatSource[]): ChatPart => ({
  id,
  type: 'tool',
  name: 'web_search',
  input: '{}',
  sources,
})

describe('sourcesOfParts', () => {
  it('keeps first-seen order across calls and collapses one page seen twice', () => {
    const parts = [
      search('one', [source('https://a.test/page'), source('https://b.test/')]),
      { id: 'text', type: 'text', text: 'answer' } satisfies ChatPart,
      search('two', [source('https://b.test'), source('https://c.test/page#part')]),
    ]

    expect(sourcesOfParts(parts).map((entry) => entry.url)).toEqual([
      'https://a.test/page',
      'https://b.test/',
      'https://c.test/page#part',
    ])
  })

  it('ignores parts that carry no pages', () => {
    expect(sourcesOfParts([{ id: 'text', type: 'text', text: 'answer' }])).toEqual([])
  })
})

describe('groupParts', () => {
  it('keeps a picture answer outside the steps around it', () => {
    const blocks = groupParts(
      [
        tool('one', 'bash'),
        tool('two', 'bash'),
        tool('picture', generateImageName),
        tool('three', 'bash'),
      ],
      { liveId: '' },
    )

    expect(blocks.map((block) => block.kind)).toEqual(['steps', 'part', 'part'])
    expect(blocks[1]?.key).toBe('part:picture')
    expect(blocks[2]?.kind === 'part' ? blocks[2].entry.part.id : undefined).toBe('three')
  })
})

describe('mediaOf', () => {
  it('draws a step picture in the strip and leaves an answer to its own card', () => {
    const media = mediaOf([
      tool('picture', generateImageName, [picture('a')]),
      tool('screenshot', 'browser', [picture('b')]),
    ])

    expect(media.map((group) => group.partId)).toEqual(['screenshot'])
  })
})
