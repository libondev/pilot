import type { ChatPart } from './chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { parseChatParts } from './chat.js'

/**
 * A reply is stored as JSON and read back through `parseChatParts`, which drops anything it does not
 * recognize. Every part type that can be stored has to survive that round trip, or the run shows a
 * line the next open silently loses.
 */
describe('parseChatParts', () => {
  const parts: ChatPart[] = [
    { id: 'p1', type: 'text', text: 'done', displayText: 'shown' },
    { id: 'p2', type: 'thinking', text: 'considering', durationMs: 120 },
    {
      id: 'p3',
      type: 'tool',
      name: 'read',
      input: '{"path":"src/main.ts"}',
      output: 'const x = 1',
      durationMs: 12,
    },
    { id: 'p4', type: 'notice', code: 'imageOmitted', count: 2 },
    {
      id: 'p5',
      type: 'notice',
      code: 'hookMessage',
      message: 'a hook asked for attention',
      translation: { key: 'chat.hookNotice.background', params: { reason: 'lint' } },
    },
    { id: 'p6', type: 'suggestions', items: [{ label: 'Continue', text: 'Keep going' }] },
  ]

  it('keeps every stored part, including both notice kinds', () => {
    const read = parseChatParts(JSON.stringify(parts))

    expect(read).toEqual(parts)
  })

  it('drops a part it cannot recognize instead of failing the whole reply', () => {
    const read = parseChatParts(
      JSON.stringify([...parts, { id: 'bad', type: 'notice', code: 'unknown' }, { id: 7 }]),
    )

    expect(read).toEqual(parts)
  })
})
