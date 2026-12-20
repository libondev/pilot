import type { ToolCall } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import {
  withTextDelta,
  withThinkingDelta,
  withThinkingDuration,
  withThinkingEnd,
  withToolCall,
} from './chat-parts.js'

describe('thinking parts', () => {
  it('opens on the first non-blank delta and grows with subsequent deltas including whitespace', () => {
    const ignored = withThinkingDelta([], '   \n')

    expect(ignored.parts).toEqual([])
    expect(ignored.added).toBeUndefined()
    expect(ignored.grown).toBeUndefined()

    const opened = withThinkingDelta(ignored.parts, 'first')

    expect(opened.added).toEqual({ id: 'p0', type: 'thinking', text: 'first' })
    expect(opened.parts).toEqual([{ id: 'p0', type: 'thinking', text: 'first' }])

    const spaced = withThinkingDelta(opened.parts, '\n')

    expect(spaced.grown).toEqual({ id: 'p0', type: 'thinking', text: 'first\n' })

    const more = withThinkingDelta(spaced.parts, 'second')

    expect(more.grown).toEqual({ id: 'p0', type: 'thinking', text: 'first\nsecond' })

    const ended = withThinkingEnd(more.parts, {
      text: 'first\nsecond',
      durationMs: 42,
    })

    expect(ended.grown).toEqual({
      id: 'p0',
      type: 'thinking',
      text: 'first\nsecond',
      durationMs: 42,
    })
  })

  it('creates no part for encrypted or empty thinking blocks without text', () => {
    const ended = withThinkingEnd([], {
      text: '',
      durationMs: 313,
    })

    expect(ended.parts).toEqual([])
    expect(ended.added).toBeUndefined()
    expect(ended.grown).toBeUndefined()

    const closed = withThinkingDuration([], 313)

    expect(closed.parts).toEqual([])
    expect(closed.grown).toBeUndefined()

    const text = withTextDelta(closed.parts, 'answer')

    expect(text.parts).toEqual([{ id: 'p0', type: 'text', text: 'answer' }])
  })

  it('creates a redacted thinking part without persisting the adapter placeholder text', () => {
    const ended = withThinkingEnd([], {
      text: '[Reasoning redacted]',
      durationMs: 120,
      redacted: true,
    })

    expect(ended.added).toEqual({
      id: 'p0',
      type: 'thinking',
      text: '',
      durationMs: 120,
      redacted: true,
    })
    expect(ended.parts).toEqual([ended.added])

    const emptyRedacted = withThinkingEnd([], {
      text: '',
      durationMs: 80,
      redacted: true,
    })

    expect(emptyRedacted.added).toEqual({
      id: 'p0',
      type: 'thinking',
      text: '',
      durationMs: 80,
      redacted: true,
    })
  })

  it('does not touch a closed thinking block when a following block is empty or starts fresh', () => {
    const first = withThinkingEnd(withThinkingDelta([], 'first thought').parts, {
      text: 'first thought',
      durationMs: 100,
    })

    const emptySecond = withThinkingEnd(first.parts, {
      text: '',
      durationMs: 10,
    })

    expect(emptySecond.parts).toEqual(first.parts)
    expect(emptySecond.added).toBeUndefined()
    expect(emptySecond.grown).toBeUndefined()

    const second = withThinkingDelta(first.parts, 'second thought')

    expect(second.added).toEqual({ id: 'p1', type: 'thinking', text: 'second thought' })
    expect(second.parts).toHaveLength(2)
  })

  it('preserves streamed text if thinking_end arrives with blank text on an open block', () => {
    const opened = withThinkingDelta([], 'streamed thought')
    const ended = withThinkingEnd(opened.parts, {
      text: '   ',
      durationMs: 55,
    })

    expect(ended.grown).toEqual({
      id: 'p0',
      type: 'thinking',
      text: 'streamed thought',
      durationMs: 55,
    })
  })
})

describe('tool parts', () => {
  it('attaches the display-only environment only when one is given', () => {
    const call = {
      type: 'toolCall',
      id: 'call-1',
      name: 'bash',
      arguments: { command: 'go test ./...' },
    } as ToolCall

    const local = withToolCall([], call)

    expect(local.added).toEqual({
      id: 'call-1',
      type: 'tool',
      name: 'bash',
      input: JSON.stringify({ command: 'go test ./...' }, null, 2),
    })
    expect(local.added && 'environment' in local.added).toBe(false)

    const environment = { kind: 'wsl' as const, distro: 'Ubuntu', cwd: '/home/user/project' }
    const remote = withToolCall([], call, environment)

    expect(remote.added).toMatchObject({ environment })
  })
})
