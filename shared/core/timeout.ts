/** Rejects with the error `onTimeout` builds when `task` has not settled within `ms`. */
export const withTimeout = async <T>(
  task: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined

  // The loser of the race keeps running; its rejection must not surface as unhandled
  void task.catch(() => undefined)

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms)
    timer.unref()
  })

  try {
    return await Promise.race([task, timeout])
  } finally {
    clearTimeout(timer)
  }
}
