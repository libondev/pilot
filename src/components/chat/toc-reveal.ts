import type { VirtualListScrollToOptions } from 'pxd'

const ALIGN_TOLERANCE_PX = 1
const MAX_SETTLE_FRAMES = 6
const QUIET_SETTLE_FRAMES = 2

export const alignElementToTop = (container: HTMLElement, element: HTMLElement): boolean => {
  const delta = element.getBoundingClientRect().top - container.getBoundingClientRect().top
  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight)
  const nextTop = Math.max(0, Math.min(maxScroll, container.scrollTop + delta))

  if (Math.abs(nextTop - container.scrollTop) > ALIGN_TOLERANCE_PX) {
    container.scrollTop = nextTop
    return true
  }

  return false
}

export type TocRevealerOptions = {
  getSessionId: () => string | undefined
  getIndex: (entryId: string) => number | undefined
  getMessageCount: () => number
  hasEarlier: () => boolean
  loadEarlier: () => Promise<void>
  stopEarlierTracking: () => void
  clearAutoloadIntent?: () => void
  waitRender: () => Promise<void>
  scrollToIndex: (index: number, options?: VirtualListScrollToOptions) => void
  alignToEntry: (entryId: string) => boolean
  bindUserCancel?: (onCancel: () => void) => () => void
  requestFrame?: (callback: () => void) => number
  cancelFrame?: (id: number) => void
}

/** Loads earlier pages on demand and keeps the target aligned across post-load layout shifts. */
export const createTocRevealer = (options: TocRevealerOptions) => {
  let request = 0
  let stopSettling: (() => void) | undefined

  const scheduleFrame =
    options.requestFrame ?? ((callback: () => void) => window.requestAnimationFrame(callback))
  const clearFrame = options.cancelFrame ?? ((id: number) => window.cancelAnimationFrame(id))

  const stopActiveSettle = () => {
    stopSettling?.()
    stopSettling = undefined
  }

  const cancel = () => {
    request += 1
    stopActiveSettle()
  }

  const startSettling = (entryId: string, sessionId: string | undefined, current: number) => {
    let frame = 0
    let frames = 0
    let quietFrames = 0
    let stopped = false

    const stop = () => {
      if (stopped) {
        return
      }

      stopped = true

      if (frame) {
        clearFrame(frame)
        frame = 0
      }

      unbindCancel?.()

      if (stopSettling === stop) {
        stopSettling = undefined
      }
    }

    const unbindCancel = options.bindUserCancel?.(stop)
    stopSettling = stop

    const tick = () => {
      frame = 0

      if (stopped || current !== request || options.getSessionId() !== sessionId) {
        stop()
        return
      }

      frames += 1

      if (options.alignToEntry(entryId)) {
        quietFrames = 0
      } else {
        quietFrames += 1
      }

      if (quietFrames >= QUIET_SETTLE_FRAMES || frames >= MAX_SETTLE_FRAMES) {
        stop()
        return
      }

      frame = scheduleFrame(tick)
    }

    frame = scheduleFrame(tick)
  }

  const reveal = async (entryId: string, scrollOptions?: VirtualListScrollToOptions) => {
    const current = (request += 1)
    const sessionId = options.getSessionId()

    stopActiveSettle()
    options.stopEarlierTracking()
    options.clearAutoloadIntent?.()

    while (options.getIndex(entryId) === undefined && options.hasEarlier()) {
      const count = options.getMessageCount()

      await options.loadEarlier()

      if (current !== request || options.getSessionId() !== sessionId) {
        return
      }

      if (options.getMessageCount() <= count) {
        break
      }
    }

    // Also cancels any scroll-preserving load that was already in flight when this reveal joined it.
    options.stopEarlierTracking()
    options.clearAutoloadIntent?.()

    await options.waitRender()

    if (current !== request || options.getSessionId() !== sessionId) {
      return
    }

    const index = options.getIndex(entryId)

    if (index === undefined) {
      return
    }

    options.scrollToIndex(index, scrollOptions)
    options.alignToEntry(entryId)
    startSettling(entryId, sessionId, current)
  }

  return {
    reveal,
    cancel,
  }
}
