import type {
  ChatApprovalPause,
  ChatPart,
  ChatPicture,
  ChatSource,
} from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { generateImageName } from '../../../shared/tools/generate-image.js'
import {
  groupParts,
  heldForApproval,
  mediaImagesOf,
  mediaOf,
  skillNameOf,
  sourcesOfParts,
  splitReplySegments,
} from './part-rules.js'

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

const output = (id: string): ChatPart => ({ id, type: 'output-image', mimeType: 'image/png' })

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
  it('keeps the reply chunks around a steered prompt in order, marking the tail', () => {
    const prompt: ChatPart = { id: 'steer-1', type: 'prompt', text: 'change course' }
    const segments = splitReplySegments([
      tool('one', 'bash'),
      prompt,
      { id: 'answer', type: 'text', text: 'ok' },
    ])

    expect(segments.map((segment) => segment.kind)).toEqual(['reply', 'prompt', 'reply'])
    expect(segments[0]?.last).toBe(false)
    expect(segments[1]?.last).toBe(false)
    expect(segments[2]?.last).toBe(true)
    expect(segments[2]?.kind === 'reply' ? segments[2].parts.map((part) => part.id) : []).toEqual([
      'answer',
    ])
  })

  it('adds an empty trailing reply when the message ends on a steered prompt', () => {
    const segments = splitReplySegments([
      { id: 'answer', type: 'text', text: 'first' },
      { id: 'steer-1', type: 'prompt', text: 'change course' },
    ])

    expect(segments.map((segment) => segment.kind)).toEqual(['reply', 'prompt', 'reply'])
    expect(segments[2]).toMatchObject({ last: true, parts: [] })
  })

  it('keeps a plain reply as one trailing segment', () => {
    expect(splitReplySegments([])).toEqual([
      { kind: 'reply', key: 'reply:end', parts: [], last: true },
    ])
  })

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

  it('reads consecutive pictures as one set', () => {
    const blocks = groupParts([output('a'), output('b'), output('c'), tool('one', 'bash')], {
      liveId: '',
    })

    expect(blocks.map((block) => block.kind)).toEqual(['gallery', 'part'])
    expect(blocks[0]?.kind === 'gallery' ? blocks[0].entries.length : 0).toBe(3)
    expect(blocks[0]?.kind === 'gallery' ? blocks[0].entries.map((e) => e.ordinal) : []).toEqual([
      1, 2, 3,
    ])
  })

  it('keeps every picture set a gallery, split by whatever stands between them', () => {
    const blocks = groupParts([output('a'), tool('one', 'bash'), output('b'), output('c')], {
      liveId: '',
    })

    expect(blocks.map((block) => block.kind)).toEqual(['gallery', 'part', 'gallery'])
  })
})

describe('mediaOf', () => {
  it('leaves a picture answer to its own card', () => {
    const media = mediaOf([
      tool('picture', generateImageName, [picture('a')]),
      tool('screenshot', 'browser', [picture('b')]),
    ])

    expect(media.map((group) => group.partId)).toEqual(['screenshot'])
  })

  it('keeps every picture a call returned, every frame of a live view included', () => {
    const media = mediaOf([
      tool('one', 'browser', [picture('a')]),
      tool('two', 'browser', [picture('b')]),
    ])

    expect(mediaImagesOf(media).map((image) => image.id)).toEqual(['a', 'b'])
  })
})

describe('skillNameOf', () => {
  const read = (path: string, output?: string): ChatPart => ({
    id: 'call-1',
    type: 'tool',
    name: 'read',
    input: JSON.stringify({ path }),
    ...(output === undefined ? {} : { output }),
  })
  const doc = (...frontmatter: string[]) => ['---', ...frontmatter, '---', '', '# Body'].join('\n')

  it('names the skill by its frontmatter, else its folder', () => {
    expect(
      skillNameOf(
        read('/home/me/.agents/skills/a/SKILL.md', doc('name: renamed', 'description: A skill.')),
      ),
    ).toBe('renamed')
    expect(
      skillNameOf(
        read(
          'C:\\Users\\me\\.agents\\skills\\pilot-release\\SKILL.md',
          doc('description: A skill.'),
        ),
      ),
    ).toBe('pilot-release')
  })

  it('names nothing for a plain read or another file', () => {
    expect(skillNameOf(read('/home/me/notes/SKILL.md', doc('name: nope')))).toBe('')
    expect(skillNameOf(read('/home/me/.agents/skills/a/SKILL.md', '# No frontmatter'))).toBe('')
    expect(skillNameOf(read('/home/me/.agents/skills/a/SKILL.md'))).toBe('')
    expect(
      skillNameOf(read('/home/me/.agents/skills/a/notes.md', doc('description: A skill.'))),
    ).toBe('')
    expect(skillNameOf({ id: 'p', type: 'text', text: 'answer' })).toBe('')
  })
})

describe('heldForApproval', () => {
  const pause = (over: Partial<ChatApprovalPause> = {}): ChatApprovalPause => ({
    requestId: 'r',
    partId: 'c1',
    tool: 'bash',
    command: ['ls'],
    reason: 'guarded',
    rememberable: true,
    ...over,
  })

  const call = (output?: string): ChatPart => ({
    id: 'c1',
    type: 'tool',
    name: 'bash',
    input: '{}',
    ...(output === undefined ? {} : { output }),
  })

  it('holds a live approval over its unanswered call only while the run streams', () => {
    expect(heldForApproval(call(), pause(), true)).toBe(true)
    expect(heldForApproval(call('ok'), pause(), true)).toBe(false)
    expect(heldForApproval(call(), pause(), false)).toBe(false)
  })

  it('holds a restored approval over its call even though the call was closed as interrupted', () => {
    const restored = pause({ restored: true })

    expect(heldForApproval(call('interrupted'), restored, false)).toBe(true)
    expect(
      heldForApproval({ id: 'other', type: 'tool', name: 'bash', input: '{}' }, restored, false),
    ).toBe(false)
  })
})
