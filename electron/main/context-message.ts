/** Dynamic facts travel in messages, never in the cached system prompt. */
export const contextMessageOf = (now: Date) => {
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  return [
    '<system-reminder>',
    `Date: ${date}.`,
    "The prompt's skills, instructions and tools are a snapshot from the start of this conversation. Treat the snapshot as current until the user refreshes it; a file changed since then may not be reflected.",
    '</system-reminder>',
  ].join('\n')
}
