import { describe, expect, it, vi } from 'vite-plus/test'
import { createPauseRegistry, pauseKindOf } from './pause-registry.js'

type Pause = { requestId: string; text: string }

const make = () =>
  createPauseRegistry<Pause, string>('question', () => ({
    reject: new Error('stopped'),
  }))

describe('pause registry', () => {
  it('answers by request id and clears the occupancy', async () => {
    const pending = make()
    const promise = pending.ask({
      sessionId: 's-answer',
      pause: { text: 'which?' },
      signal: undefined,
      notify: () => undefined,
    })

    expect(pauseKindOf('s-answer')).toBe('question')
    const pause = pending.pauseOf('s-answer')
    expect(pause?.text).toBe('which?')

    expect(pending.answer(pause!.requestId, 'this one')).toBeDefined()
    await expect(promise).resolves.toBe('this one')
    expect(pauseKindOf('s-answer')).toBeUndefined()
    expect(pending.pauseOf('s-answer')).toBeUndefined()
  })

  it('rejects a second pause while one is held instead of replacing it', async () => {
    const pending = make()
    const first = pending.ask({
      sessionId: 's-held',
      pause: { text: 'first' },
      signal: undefined,
      notify: () => undefined,
    })

    await expect(
      pending.ask({
        sessionId: 's-held',
        pause: { text: 'second' },
        signal: undefined,
        notify: () => undefined,
      }),
    ).rejects.toThrow(/already waiting/)

    pending.answer(pending.pauseOf('s-held')!.requestId, 'done')
    await expect(first).resolves.toBe('done')
  })

  it('releases the occupancy when publishing the pause fails', async () => {
    const pending = make()
    const boom = new Error('window gone')

    await expect(
      pending.ask({
        sessionId: 's-publish',
        pause: { text: 'x' },
        signal: undefined,
        notify: () => {
          throw boom
        },
      }),
    ).rejects.toBe(boom)

    expect(pauseKindOf('s-publish')).toBeUndefined()
    expect(pending.pauseOf('s-publish')).toBeUndefined()

    const retry = pending.ask({
      sessionId: 's-publish',
      pause: { text: 'again' },
      signal: undefined,
      notify: () => undefined,
    })
    pending.answer(pending.pauseOf('s-publish')!.requestId, 'ok')
    await expect(retry).resolves.toBe('ok')
  })

  it('still answers when the settle notification fails', async () => {
    const pending = make()
    let calls = 0
    const promise = pending.ask({
      sessionId: 's-settle',
      pause: { text: 'x' },
      signal: undefined,
      notify: () => {
        calls += 1
        if (calls > 1) {
          throw new Error('window gone')
        }
      },
    })

    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    pending.answer(pending.pauseOf('s-settle')!.requestId, 'answered')
    await expect(promise).resolves.toBe('answered')
    expect(pauseKindOf('s-settle')).toBeUndefined()
    warn.mockRestore()
  })

  it('abort settles with the abort outcome and frees the session', async () => {
    const pending = make()
    const controller = new AbortController()
    const promise = pending.ask({
      sessionId: 's-abort',
      pause: { text: 'x' },
      signal: controller.signal,
      notify: () => undefined,
    })

    controller.abort()

    await expect(promise).rejects.toThrow('stopped')
    expect(pauseKindOf('s-abort')).toBeUndefined()
  })

  it('tells the hooks as a pause opens and as it settles', async () => {
    const asked: { requestId: string; callId?: string }[] = []
    const settled: string[] = []
    const pending = createPauseRegistry<Pause, string>('approval', () => ({ resolve: 'stopped' }), {
      asked: (entry) => asked.push({ requestId: entry.requestId, callId: entry.callId }),
      settled: (requestId) => settled.push(requestId),
    })
    const promise = pending.ask({
      sessionId: 's-store',
      pause: { text: 'hold' },
      callId: 'call-1',
      signal: undefined,
      notify: () => undefined,
    })

    expect(asked).toHaveLength(1)
    expect(asked[0]?.callId).toBe('call-1')

    const requestId = pending.pauseOf('s-store')!.requestId

    pending.answer(requestId, 'ok')
    await expect(promise).resolves.toBe('ok')
    expect(settled).toEqual([requestId])
  })
})
