import { onUnmounted, ref, watch, type Ref } from 'vue'

/** Longest a pending update may wait, however expensive the last render was. */
const maxWait = 2000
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
  const shown = ref(value())
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame = 0
  let updatableAt = 0

  const cancelTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const apply = () => {
    cancelTimer()
    const startedAt = performance.now()

    shown.value = value()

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
      // Keep the latest value pending; an older timer may still be waiting
      if (timer === undefined) {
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
