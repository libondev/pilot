import { describe, expect, it, vi } from 'vite-plus/test'
import { alignElementToTop, createTocRevealer } from './toc-reveal.js'

const createFrameQueue = () => {
  let nextId = 1
  const callbacks = new Map<number, () => void>()

  return {
    requestFrame: (callback: () => void) => {
      const id = nextId++
      callbacks.set(id, callback)
      return id
    },
    cancelFrame: (id: number) => {
      callbacks.delete(id)
    },
    flushOne: () => {
      const entry = callbacks.entries().next()

      if (entry.done) {
        return false
      }

      const [id, callback] = entry.value
      callbacks.delete(id)
      callback()
      return true
    },
    pendingCount: () => callbacks.size,
  }
}

const fakeElement = (top: number, scrollTop = 0, scrollHeight = 2000, clientHeight = 500) =>
  ({
    scrollTop,
    scrollHeight,
    clientHeight,
    getBoundingClientRect: () => ({ top }),
  }) as unknown as HTMLElement

describe('alignElementToTop', () => {
  it('moves scrollTop by the element delta relative to the container', () => {
    const container = fakeElement(100, 400, 2000, 500)
    const target = fakeElement(250)

    expect(alignElementToTop(container, target)).toBe(true)
    expect(container.scrollTop).toBe(550)
  })

  it('clamps scrollTop to [0, scrollHeight - clientHeight]', () => {
    const container = fakeElement(100, 100, 1000, 500)
    const above = fakeElement(-200)

    expect(alignElementToTop(container, above)).toBe(true)
    expect(container.scrollTop).toBe(0)

    const below = fakeElement(1200)
    expect(alignElementToTop(container, below)).toBe(true)
    expect(container.scrollTop).toBe(500)
  })

  it('returns false when already aligned within 1px or clamped', () => {
    const container = fakeElement(100, 300, 1000, 500)
    const aligned = fakeElement(100.5)

    expect(alignElementToTop(container, aligned)).toBe(false)
    expect(container.scrollTop).toBe(300)

    container.scrollTop = 0
    expect(alignElementToTop(container, fakeElement(20))).toBe(false)
  })
})

describe('createTocRevealer', () => {
  it('loads earlier pages until target appears, stops tracking, scrolls and aligns on first click', async () => {
    const frames = createFrameQueue()
    const calls: string[] = []
    let loaded = 0
    const pages = [[{ id: 'm3' }, { id: 'm4' }], [{ id: 'm2' }], [{ id: 'm1' }]]
    let messages = [...pages[0]!]

    const revealer = createTocRevealer({
      getSessionId: () => 's1',
      getIndex: (id) => {
        const index = messages.findIndex((item) => item.id === id)
        return index >= 0 ? index : undefined
      },
      getMessageCount: () => messages.length,
      hasEarlier: () => loaded < pages.length - 1,
      loadEarlier: async () => {
        calls.push('loadEarlier')
        loaded += 1
        messages = [...pages[loaded]!, ...messages]
      },
      stopEarlierTracking: () => {
        calls.push('stopEarlierTracking')
      },
      clearAutoloadIntent: () => {
        calls.push('clearAutoloadIntent')
      },
      waitRender: async () => {
        calls.push('waitRender')
      },
      scrollToIndex: (index) => {
        calls.push(`scrollToIndex:${index}`)
      },
      alignToEntry: (id) => {
        calls.push(`align:${id}`)
        return false
      },
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    })

    await revealer.reveal('m1')

    expect(calls).toEqual([
      'stopEarlierTracking',
      'clearAutoloadIntent',
      'loadEarlier',
      'loadEarlier',
      'stopEarlierTracking',
      'clearAutoloadIntent',
      'waitRender',
      'scrollToIndex:0',
      'align:m1',
    ])
    expect(frames.pendingCount()).toBe(1)
  })

  it('re-stops earlier tracking after joining an already in-flight load', async () => {
    const frames = createFrameQueue()
    const stopEarlierTracking = vi.fn()
    let loaded = false
    let resolveLoad: (() => void) | undefined

    const revealer = createTocRevealer({
      getSessionId: () => 's1',
      getIndex: (id) => (loaded && id === 'm1' ? 0 : undefined),
      getMessageCount: () => (loaded ? 2 : 1),
      hasEarlier: () => !loaded,
      loadEarlier: () =>
        new Promise<void>((resolve) => {
          resolveLoad = () => {
            loaded = true
            resolve()
          }
        }),
      stopEarlierTracking,
      waitRender: async () => undefined,
      scrollToIndex: vi.fn(),
      alignToEntry: () => false,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    })

    const promise = revealer.reveal('m1')
    expect(stopEarlierTracking).toHaveBeenCalledTimes(1)

    resolveLoad?.()
    await promise

    expect(stopEarlierTracking).toHaveBeenCalledTimes(2)
  })

  it('re-aligns across layout shifts and stops after two quiet frames or max frames', async () => {
    const frames = createFrameQueue()
    const shifts = [true, true, true, false, false]
    const alignToEntry = vi.fn(() => shifts.shift() ?? false)

    const revealer = createTocRevealer({
      getSessionId: () => 's1',
      getIndex: () => 2,
      getMessageCount: () => 5,
      hasEarlier: () => false,
      loadEarlier: async () => undefined,
      stopEarlierTracking: () => undefined,
      waitRender: async () => undefined,
      scrollToIndex: () => undefined,
      alignToEntry,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    })

    await revealer.reveal('m2')
    expect(alignToEntry).toHaveBeenCalledTimes(1)

    expect(frames.flushOne()).toBe(true) // true -> quiet 0
    expect(frames.flushOne()).toBe(true) // true -> quiet 0
    expect(frames.flushOne()).toBe(true) // false -> quiet 1
    expect(frames.flushOne()).toBe(true) // false -> quiet 2 -> stop
    expect(frames.flushOne()).toBe(false)
    expect(alignToEntry).toHaveBeenCalledTimes(5)

    // Always shifting caps at 6 settle frames.
    const alwaysShift = vi.fn(() => true)
    const capped = createTocRevealer({
      getSessionId: () => 's1',
      getIndex: () => 2,
      getMessageCount: () => 5,
      hasEarlier: () => false,
      loadEarlier: async () => undefined,
      stopEarlierTracking: () => undefined,
      waitRender: async () => undefined,
      scrollToIndex: () => undefined,
      alignToEntry: alwaysShift,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    })

    await capped.reveal('m2')
    let flushed = 0

    while (frames.flushOne()) {
      flushed += 1
    }

    expect(flushed).toBe(6)
    expect(alwaysShift).toHaveBeenCalledTimes(7)
  })

  it('cancels on newer reveal, session change, or user scroll interaction', async () => {
    const frames = createFrameQueue()
    let sessionId = 's1'
    let cancelUser: (() => void) | undefined
    const scrollToIndex = vi.fn()
    const alignToEntry = vi.fn(() => true)

    let releaseFirst: (() => void) | undefined
    const firstLoad = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const revealer = createTocRevealer({
      getSessionId: () => sessionId,
      getIndex: (id) => (id === 'm2' ? 1 : undefined),
      getMessageCount: () => 2,
      hasEarlier: () => true,
      loadEarlier: () => firstLoad,
      stopEarlierTracking: () => undefined,
      waitRender: async () => undefined,
      scrollToIndex,
      alignToEntry,
      bindUserCancel: (onCancel) => {
        cancelUser = onCancel
        return () => {
          cancelUser = undefined
        }
      },
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
    })

    const first = revealer.reveal('m1')
    const second = revealer.reveal('m2')

    releaseFirst?.()
    await Promise.all([first, second])

    expect(scrollToIndex).toHaveBeenCalledTimes(1)
    expect(scrollToIndex).toHaveBeenCalledWith(1, undefined)
    expect(frames.pendingCount()).toBe(1)

    cancelUser?.()
    expect(frames.pendingCount()).toBe(0)

    await revealer.reveal('m2')
    expect(frames.pendingCount()).toBe(1)
    sessionId = 's2'
    expect(frames.flushOne()).toBe(true)
    expect(frames.pendingCount()).toBe(0)
  })
})
