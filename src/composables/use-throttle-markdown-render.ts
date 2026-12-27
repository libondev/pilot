import { isNil } from 'pxd/utils/is'
import { onUnmounted, shallowRef, watch, type Ref } from 'vue'

/** Longest a pending update may wait, however expensive the last render was. */
const maxWait = 500
/** A render is given this multiple of its own cost before the next one may start. */
const costRate = 2

/**
 * Holds markdown updates back while a reply streams: parsing the whole document per token costs a frame
 * per token. A render starts once the previous had twice its duration (capped at `maxWait`).
 */
export const useThrottleMarkdownRender = (
  value: () => string,
  streaming: () => boolean,
): Ref<string> => {
  const shown = shallowRef(value())
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame = 0
  let updatableAt = 0

  const cancelTimer = () => {
    if (!isNil(timer)) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const apply = () => {
    cancelTimer()

    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }

    const startedAt = performance.now()

    shown.value = value()

    // rAF is paused while the window is hidden: the callback would never advance `updatableAt`,
    // leaving every following delta to parse the document synchronously. Keep the wait cap instead.
    if (document.hidden) {
      updatableAt = startedAt + maxWait

      return
    }

    // The patch lands before the next frame; timing to it measures parsing and layout together
    frame = requestAnimationFrame(() => {
      frame = 0
      const now = performance.now()

      updatableAt = now + Math.min(maxWait, (now - startedAt) * costRate)
    })
  }

  const schedule = () => {
    cancelTimer()

    const delay = updatableAt - performance.now()

    timer = setTimeout(apply, Math.max(0, delay))
  }

  watch(value, () => {
    if (!streaming()) {
      cancelTimer()
      shown.value = value()

      return
    }

    if (performance.now() < updatableAt) {
      if (isNil(timer)) {
        schedule()
      }

      return
    }

    apply()
  })

  // The last token often arrives without a value change being scheduled again
  watch(streaming, (active) => {
    if (!active) {
      cancelTimer()

      if (frame) {
        cancelAnimationFrame(frame)
        frame = 0
      }

      updatableAt = 0
      shown.value = value()
    }
  })

  onUnmounted(() => {
    cancelTimer()

    if (frame) {
      cancelAnimationFrame(frame)
    }
  })

  return shown
}
