/**
 * Coalesces stream chunks on their way to the renderer. A fast model emits a delta per token, and one
 * IPC message per token costs more than drawing it, so chunks for the same part are held for about a
 * frame and sent as one.
 *
 * Staying ahead of anything that carries the full text is the caller's job: a part event or a state
 * snapshot that overtakes a buffered delta appends the same text twice.
 */

export type DeltaBuffer = {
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
