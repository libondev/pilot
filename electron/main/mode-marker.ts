/** The transcript markers that record which mode a conversation is in. */
const MODE_OPEN = '<agent-mode>'
const MODE_CLOSE = '</agent-mode>'

/** How the transcript marks the mode a conversation is in, so a switch is detected exactly once. */
export const modeMarkerOf = (id: string) => `${MODE_OPEN}${id}${MODE_CLOSE}`

/** The system message a mode delivers; also what a replayed `mode` part turns back into. */
export const modeMessageOf = (mode: { id: string; instructions: string }) =>
  [modeMarkerOf(mode.id), mode.instructions].join('\n')

/** The mode a system message announces, or undefined when that message is not a mode marker. */
export const modeOfMessage = (content: string): string | undefined => {
  if (!content.startsWith(MODE_OPEN)) {
    return undefined
  }

  const end = content.indexOf(MODE_CLOSE, MODE_OPEN.length)

  return end === -1 ? undefined : content.slice(MODE_OPEN.length, end) || undefined
}
