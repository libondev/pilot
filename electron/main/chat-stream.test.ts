import type { AssistantMessage, AssistantMessageEvent } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { createModelRound } from './chat-stream.js'

const message = (text: string): AssistantMessage =>
  ({
    role: 'assistant',
    content: text ? [{ type: 'text', text }] : [],
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
    stopReason: 'stop',
    timestamp: 0,
  }) as AssistantMessage

const scripted = (events: AssistantMessageEvent[]) => ({
  async *[Symbol.asyncIterator]() {
    for (const event of events) {
      yield event
    }
  },
  result: async () => message('from result'),
})

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

const makeHooks = () => {
  const calls: string[] = []

  return {
    calls,
    hooks: {
      text: (delta: string) => calls.push(`text:${delta}`),
      thinkingDelta: (delta: string) => {
        calls.push(`thinkingDelta:${delta}`)

        return true
      },
      thinkingElapsed: (durationMs: number) => calls.push(`thinkingElapsed:${durationMs}`),
      thinkingEnd: (input: { text: string; durationMs: number; redacted?: true }) =>
        calls.push(`thinkingEnd:${input.text}:${input.durationMs}:${input.redacted ?? false}`),
      toolCall: (call: { name: string }) => calls.push(`toolCall:${call.name}`),
      flushDeltas: () => calls.push('flush'),
    },
  }
}

const event = <T extends AssistantMessageEvent['type']>(type: T, fields: Record<string, unknown>) =>
  ({ type, ...fields }) as unknown as AssistantMessageEvent

describe('model round', () => {
  it('folds streamed text, thinking blocks and tool calls in event order', async () => {
    const controller = new AbortController()
    const { calls, hooks } = makeHooks()
    const stream = scripted([
      event('thinking_start', { contentIndex: 0, partial: message('') }),
      event('thinking_delta', { contentIndex: 0, delta: 'hm', partial: message('') }),
      event('thinking_end', {
        contentIndex: 0,
        content: 'hm',
        partial: { ...message(''), content: [{ type: 'thinking', thinking: 'hm' }] },
      }),
      event('text_delta', { contentIndex: 1, delta: 'hi', partial: message('hi') }),
      event('toolcall_end', {
        contentIndex: 2,
        toolCall: { id: 'call-1', name: 'bash', arguments: { command: 'ls' } },
        partial: message('hi'),
      }),
      event('done', { reason: 'toolUse', message: message('hi') }),
    ])
    const round = createModelRound({ controller, startedAt: 0, hooks, now: () => 0 })
    const result = await round.read(stream)

    expect(result.message.content).toEqual([{ type: 'text', text: 'hi' }])
    expect(result.calls).toEqual([{ id: 'call-1', name: 'bash', arguments: { command: 'ls' } }])
    expect(calls).toEqual([
      'flush',
      'thinkingDelta:hm',
      'flush',
      'thinkingEnd:hm:0:false',
      'text:hi',
      'flush',
      'toolCall:bash',
      'flush',
    ])
  })

  it('closes an open thought when text begins and reports its elapsed time', async () => {
    const controller = new AbortController()
    const { calls, hooks } = makeHooks()
    let clock = 0
    const stream = scripted([
      event('thinking_start', { contentIndex: 0, partial: message('') }),
      event('text_delta', { contentIndex: 1, delta: 'answer', partial: message('answer') }),
      event('done', { reason: 'stop', message: message('answer') }),
    ])

    await createModelRound({
      controller,
      startedAt: 0,
      hooks,
      now: () => {
        clock += 10

        return clock
      },
    }).read(stream)

    expect(calls.some((call) => /^thinkingElapsed:\d+$/.test(call))).toBe(true)
    expect(calls).toContain('text:answer')
  })

  it('defers a stop only while a thought is open and stops at its end', async () => {
    const controller = new AbortController()
    const { hooks } = makeHooks()
    const opened = deferred()
    const openGate = deferred()
    const finishGate = deferred()
    const stream = {
      async *[Symbol.asyncIterator]() {
        yield event('thinking_start', { contentIndex: 0, partial: message('') })
        opened.resolve()
        await openGate.promise
        yield event('thinking_end', { contentIndex: 0, content: '', partial: message('') })
        await finishGate.promise
      },
      result: async () => ({ ...message(''), stopReason: 'aborted' as const }),
    }
    const round = createModelRound({ controller, startedAt: 0, hooks })
    const reading = round.read(stream)

    await opened.promise
    expect(round.deferStop()).toBe(true)
    expect(controller.signal.aborted).toBe(false)

    openGate.resolve()
    finishGate.resolve()
    await reading
    expect(controller.signal.aborted).toBe(true)
  })

  it('reports nothing to wait for when no thought is open', () => {
    const controller = new AbortController()
    const round = createModelRound({ controller, startedAt: 0, hooks: makeHooks().hooks })

    expect(round.deferStop()).toBe(false)
    expect(controller.signal.aborted).toBe(false)
  })

  it('reports first-token wait and decode stats, and falls back to the stream result', async () => {
    const controller = new AbortController()
    const { hooks } = makeHooks()
    let clock = 0
    const stream = scripted([
      event('text_start', { contentIndex: 0, partial: message('') }),
      event('text_delta', { contentIndex: 0, delta: 'a', partial: message('a') }),
      event('text_delta', { contentIndex: 0, delta: 'b', partial: message('ab') }),
    ])
    const result = await createModelRound({
      controller,
      startedAt: 0,
      hooks,
      now: () => {
        clock += 4

        return clock
      },
    }).read(stream)

    expect(result.message.content).toEqual([{ type: 'text', text: 'from result' }])
    expect(result.firstTokenMs).toBe(4)
    expect(result.deltaCount).toBe(2)
    expect(result.decodeMs).toBe(4)
    expect(result.streamedThinking).toBe(false)
  })
})
