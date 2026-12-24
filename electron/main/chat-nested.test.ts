import type { CallGate } from './chat-gate.js'
import type { Limiter } from './chat-tools.js'
import type { ChatNestedCall } from '../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { createNestedCalls } from './chat-nested.js'

const input = (signal: AbortSignal) => ({
  parentId: 'parent',
  parentTool: 'codemode',
  name: 'read',
  args: {},
  signal,
})

const makeHarness = (
  options: {
    clear?: CallGate['clear']
    run?: CallGate['run']
    acquire?: Limiter['acquire']
  } = {},
) => {
  const events: string[] = []
  const shown: ChatNestedCall[] = []

  const nested = createNestedCalls({
    gate: {
      clear: async (call, opts) => {
        events.push('clear')

        if (options.clear) {
          return options.clear(call, opts)
        }

        return { call, tool: {} as never }
      },
      run: async (entry, opts) => {
        events.push('run')

        if (options.run) {
          await options.run(entry, opts)

          return
        }

        entry.output = 'ok'
        entry.durationMs = 1
      },
    },
    runSignal: new AbortController().signal,
    budget: { take: () => true, limit: () => 10 },
    show: (_parentId, call) => shown.push(call),
    limiter: {
      acquire: async (signal) => {
        events.push('acquire')

        if (options.acquire) {
          return options.acquire(signal)
        }

        return () => events.push('release')
      },
    },
  })

  return { nested, events, shown }
}

describe('nested calls', () => {
  it('clears before taking a slot, and releases the slot after the call', async () => {
    const harness = makeHarness()
    const outcome = await harness.nested.call(input(new AbortController().signal))

    expect(outcome).toMatchObject({ output: 'ok', isError: false })
    expect(harness.events).toEqual(['clear', 'acquire', 'run', 'release'])
    expect(harness.shown.map((call) => call.status)).toEqual(['running', 'ok'])
  })

  it('never takes a slot for a refused call', async () => {
    const harness = makeHarness({
      clear: async (call) => ({
        call,
        tool: {} as never,
        output: 'denied',
        isError: true,
        refused: true,
      }),
    })
    const outcome = await harness.nested.call(input(new AbortController().signal))

    expect(outcome).toMatchObject({ output: 'denied', isError: true })
    expect(harness.events).toEqual(['clear'])
    expect(harness.shown.at(-1)?.status).toBe('denied')
  })

  it('cancels instead of running when the stop arrives while waiting for a slot', async () => {
    const controller = new AbortController()
    const harness = makeHarness({
      acquire: (signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
            { once: true },
          )
        }),
    })

    const running = harness.nested.call(input(controller.signal))

    while (!harness.events.includes('acquire')) {
      await new Promise((resolve) => setTimeout(resolve, 1))
    }

    controller.abort()

    const outcome = await running

    expect(outcome).toMatchObject({
      output: '[aborted before the tool was started]',
      isError: true,
    })
    expect(harness.events).toEqual(['clear', 'acquire'])
    expect(harness.shown.at(-1)?.status).toBe('cancelled')
  })
})
