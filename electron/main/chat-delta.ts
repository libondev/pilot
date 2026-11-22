/**
 * Coalesces stream chunks for the renderer: one IPC message per token costs more than drawing it.
 *
 * The caller must flush before anything carrying full text: a part event or state snapshot that
 * overtakes a buffered delta appends the same text twice.
 */

type DeltaBuffer = {
  push: (partId: string, delta: string) => void
  flush: () => void
}

export const createDeltaBuffer = (
  send: (partId: string, delta: string) => void,
  intervalMs = 32,
): DeltaBuffer => {
  let pending: { partId: string; delta: string } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }

    const next = pending
    pending = undefined

    if (next) {
      send(next.partId, next.delta)
    }
  }

  const push = (partId: string, delta: string) => {
    // Only one part grows at a time; a different id means the previous one just finished
    if (pending && pending.partId !== partId) {
      flush()
    }

    pending = pending ? { partId, delta: pending.delta + delta } : { partId, delta }
    timer ??= setTimeout(flush, intervalMs)
  }

  return { push, flush }
}
