const pending = new Map<string, string[]>()

/** Async hooks cannot wake a finished turn; their feedback reaches the next one instead. */
export const queueHookReminder = (sessionId: string, message: string) => {
  if (!sessionId || !message.trim()) {
    return
  }

  const list = pending.get(sessionId) ?? []
  list.push(message.trim())
  pending.set(sessionId, list.slice(-10))
}

export const takeHookReminders = (sessionId: string): string[] => {
  const list = pending.get(sessionId) ?? []
  pending.delete(sessionId)
  return list
}

export const clearHookReminders = (sessionId: string) => {
  pending.delete(sessionId)
}
