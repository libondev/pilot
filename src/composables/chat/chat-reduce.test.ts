import type { ChatMessage, ChatPart, ChatSessionState } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { applyChatEvent, applyMessageOps, applyPartDelta, withPart } from './chat-reduce.js'

const messageOf = (id: string, content = id): ChatMessage => ({
  id,
  role: 'assistant',
  seq: 1,
  content,
  createdAt: '2026-01-01T00:00:00.000Z',
})

const stateOf = (patch: Partial<ChatSessionState> = {}): ChatSessionState =>
  ({
    session: {
      id: 's1',
      containerId: 'c1',
      title: 'Chat',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      messages: [messageOf('a')],
      history: { hasEarlier: false, entries: [] },
      todos: [],
    },
    revision: 1,
    streaming: false,
    compacting: false,
    queue: [],
    parts: [],
    ...patch,
  }) as ChatSessionState

describe('applyMessageOps', () => {
  it('appends a new id and replaces the trailing one in place', () => {
    const first = messageOf('a')

    const appended = applyMessageOps([first], [{ op: 'append', message: messageOf('b') }])
    expect(appended.map((message) => message.id)).toEqual(['a', 'b'])

    const replaced = applyMessageOps(appended, [{ op: 'append', message: messageOf('b', 'new') }])
    expect(replaced.map((message) => message.content)).toEqual(['a', 'new'])
  })

  it('replaces a message found earlier in the transcript', () => {
    const before = [messageOf('a'), messageOf('b')]
    const after = applyMessageOps(before, [{ op: 'replace', message: messageOf('a', 'new') }])

    expect(after.map((message) => message.content)).toEqual(['new', 'b'])
    expect(before[0]!.content).toBe('a')
  })

  it('removes and resets', () => {
    const removed = applyMessageOps([messageOf('a'), messageOf('b')], [{ op: 'remove', id: 'a' }])
    expect(removed.map((message) => message.id)).toEqual(['b'])

    const reset = applyMessageOps(removed, [
      { op: 'reset', messages: [messageOf('c')], history: { entries: [], hasEarlier: false } },
    ])
    expect(reset.map((message) => message.id)).toEqual(['c'])
  })
})

describe('withPart', () => {
  it('replaces a matching part and appends an unseen one', () => {
    const parts: ChatPart[] = [{ id: 'p1', type: 'text', text: 'a' }]

    expect(withPart(parts, { id: 'p1', type: 'text', text: 'b' })).toEqual([
      { id: 'p1', type: 'text', text: 'b' },
    ])
    expect(withPart(parts, { id: 'p2', type: 'text', text: 'c' })).toEqual([
      { id: 'p1', type: 'text', text: 'a' },
      { id: 'p2', type: 'text', text: 'c' },
    ])
  })
})

describe('applyPartDelta', () => {
  it('grows text and thinking parts only', () => {
    const parts: ChatPart[] = [
      { id: 'p1', type: 'text', text: 'a' },
      { id: 'p2', type: 'tool', name: 'read', input: '{}' },
    ]

    expect(applyPartDelta(parts, 'p1', 'b')).toEqual([
      { id: 'p1', type: 'text', text: 'ab' },
      parts[1],
    ])
    expect(applyPartDelta(parts, 'p2', 'b')).toBeUndefined()
    expect(applyPartDelta(parts, 'missing', 'b')).toBeUndefined()
  })
})

describe('applyChatEvent', () => {
  it('ignores a stale revision and another session', () => {
    const state = stateOf()

    expect(
      applyChatEvent(state, {
        type: 'messages',
        sessionId: 's1',
        revision: 1,
        ops: [{ op: 'append', message: messageOf('b') }],
      }),
    ).toBeUndefined()
    expect(
      applyChatEvent(state, {
        type: 'messages',
        sessionId: 's2',
        revision: 2,
        ops: [{ op: 'append', message: messageOf('b') }],
      }),
    ).toBeUndefined()
  })

  it('applies transcript ops to messages and history', () => {
    const next = applyChatEvent(stateOf(), {
      type: 'messages',
      sessionId: 's1',
      revision: 2,
      ops: [{ op: 'append', message: messageOf('b') }],
    })

    expect(next?.revision).toBe(2)
    expect(next?.session.messages.map((message) => message.id)).toEqual(['a', 'b'])
    expect(next?.session.history.entries.map((entry) => entry.id)).toEqual(['b'])
  })

  it('applies a run snapshot and part events', () => {
    const running = applyChatEvent(stateOf(), {
      type: 'run',
      sessionId: 's1',
      revision: 2,
      run: { streaming: true, compacting: false, queue: [], parts: [] },
    })

    expect(running?.streaming).toBe(true)
    expect(running?.revision).toBe(2)

    const withPartState = applyChatEvent(stateOf(), {
      type: 'part',
      sessionId: 's1',
      revision: 2,
      part: { id: 'p1', type: 'text', text: 'hi' },
    })

    expect(withPartState?.parts).toEqual([{ id: 'p1', type: 'text', text: 'hi' }])
  })

  it('keeps the parts list when a delta names no part', () => {
    const state = stateOf({ parts: [{ id: 'p1', type: 'text', text: 'a' }] })

    const grown = applyChatEvent(state, {
      type: 'delta',
      sessionId: 's1',
      revision: 2,
      partId: 'p1',
      delta: 'b',
    })

    expect(grown?.parts).toEqual([{ id: 'p1', type: 'text', text: 'ab' }])

    const missed = applyChatEvent(state, {
      type: 'delta',
      sessionId: 's1',
      revision: 2,
      partId: 'p2',
      delta: 'b',
    })

    expect(missed?.parts).toBe(state.parts)
    expect(missed?.revision).toBe(2)
  })
})
