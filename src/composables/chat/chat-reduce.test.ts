import type { ChatMessage, ChatPart, ChatSessionState } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { applyChatEvent, applyPartDelta, applyTranscriptOps, withPart } from './chat-reduce.js'

const messageOf = (id: string, content = id, seq = 1): ChatMessage => ({
  id,
  role: 'assistant',
  seq,
  content,
  createdAt: '2026-01-01T00:00:00.000Z',
})

const transcriptOf = (messages: ChatMessage[], hasEarlier = false) => ({
  messages,
  history: { hasEarlier, entries: [] },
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

describe('applyTranscriptOps', () => {
  it('appends a new id and replaces the trailing one in place', () => {
    const first = messageOf('a')

    const appended = applyTranscriptOps(transcriptOf([first]), [
      { op: 'append', message: messageOf('b') },
    ])
    expect(appended.messages.map((message) => message.id)).toEqual(['a', 'b'])

    const replaced = applyTranscriptOps(appended, [
      { op: 'append', message: messageOf('b', 'new') },
    ])
    expect(replaced.messages.map((message) => message.content)).toEqual(['a', 'new'])
  })

  it('replaces a message found earlier in the transcript', () => {
    const transcript = transcriptOf([messageOf('a'), messageOf('b')])
    const after = applyTranscriptOps(transcript, [
      { op: 'replace', message: messageOf('a', 'new') },
    ])

    expect(after.messages.map((message) => message.content)).toEqual(['new', 'b'])
    expect(transcript.messages[0]!.content).toBe('a')
  })

  it('removes and resets', () => {
    const removed = applyTranscriptOps(transcriptOf([messageOf('a'), messageOf('b')]), [
      { op: 'remove', id: 'a' },
    ])
    expect(removed.messages.map((message) => message.id)).toEqual(['b'])

    const reset = applyTranscriptOps(removed, [
      { op: 'reset', messages: [messageOf('c')], history: { entries: [], hasEarlier: false } },
    ])
    expect(reset.messages.map((message) => message.id)).toEqual(['c'])
  })

  it('keeps messages loaded before a reset page', () => {
    const loaded = [messageOf('a', 'a', 1), messageOf('b', 'b', 2), messageOf('c', 'c', 3)]
    const next = applyTranscriptOps(transcriptOf(loaded), [
      {
        op: 'reset',
        messages: [messageOf('c', 'c', 3), messageOf('d', 'd', 4)],
        history: { entries: [], hasEarlier: true },
      },
    ])

    expect(next.messages.map((message) => message.seq)).toEqual([1, 2, 3, 4])
    expect(next.history.hasEarlier).toBe(false)
  })

  it('keeps the earlier flag when unloaded messages are still ahead', () => {
    const loaded = [messageOf('b', 'b', 2), messageOf('c', 'c', 3)]
    const next = applyTranscriptOps(transcriptOf(loaded, true), [
      {
        op: 'reset',
        messages: [messageOf('c', 'c', 3), messageOf('d', 'd', 4)],
        history: { entries: [], hasEarlier: true },
      },
    ])

    expect(next.messages.map((message) => message.seq)).toEqual([2, 3, 4])
    expect(next.history.hasEarlier).toBe(true)
  })

  it('drops loaded earlier messages when a reset page would leave a middle gap', () => {
    const loaded = [messageOf('m1', 'm1', 1), messageOf('m2', 'm2', 2)]
    const entries = [1, 2, 3, 4, 5, 6].map((seq) => ({
      id: `m${seq}`,
      seq,
      role: 'assistant' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
    }))
    const next = applyTranscriptOps(transcriptOf(loaded), [
      {
        op: 'reset',
        messages: [messageOf('m5', 'm5', 5), messageOf('m6', 'm6', 6)],
        history: { entries, hasEarlier: true },
      },
    ])

    expect(next.messages.map((message) => message.seq)).toEqual([5, 6])
    expect(next.history.hasEarlier).toBe(true)
  })

  it('updates history without appending an unloaded older message on replace', () => {
    const loaded = [messageOf('m5', 'm5', 5), messageOf('m6', 'm6', 6)]
    const transcript = transcriptOf(loaded, true)
    const next = applyTranscriptOps(transcript, [
      { op: 'replace', message: messageOf('m2', 'updated', 2) },
    ])

    expect(next.messages).toBe(transcript.messages)
    expect(next.messages.map((message) => message.seq)).toEqual([5, 6])
    expect(next.history.entries.map((entry) => entry.seq)).toEqual([2])
  })

  it('inserts an unseen replace message within the loaded range in seq order', () => {
    const loaded = [messageOf('m2', 'm2', 2), messageOf('m4', 'm4', 4)]
    const next = applyTranscriptOps(transcriptOf(loaded, true), [
      { op: 'replace', message: messageOf('m3', 'm3', 3) },
    ])

    expect(next.messages.map((message) => message.seq)).toEqual([2, 3, 4])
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

  it('keeps loaded messages when a reset event carries only the newest page', () => {
    const state = stateOf({
      session: {
        ...stateOf().session,
        messages: [messageOf('a', 'a', 1), messageOf('b', 'b', 2)],
        history: { hasEarlier: false, entries: [] },
      },
    })
    const next = applyChatEvent(state, {
      type: 'messages',
      sessionId: 's1',
      revision: 2,
      ops: [
        {
          op: 'reset',
          messages: [messageOf('b', 'b', 2), messageOf('c', 'c', 3)],
          history: { entries: [], hasEarlier: true },
        },
      ],
    })

    expect(next?.session.messages.map((message) => message.seq)).toEqual([1, 2, 3])
    expect(next?.session.history.hasEarlier).toBe(false)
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
