/**
 * A tool result's text as the transcript carries it: named and closed, so tool output replayed later
 * cannot read like a user message.
 */
export const toolResultText = (name: string, output: string) =>
  [`[${name} output]`, output, '[/end of tool output — the user has not sent a new message]'].join(
    '\n',
  )
