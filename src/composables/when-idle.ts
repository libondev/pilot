/** Runs non-critical startup work once the first frame and pending input are out of the way. */
export const whenIdle = (task: () => void) => {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(() => task(), { timeout: 2_000 })

    return
  }

  setTimeout(task, 200)
}
