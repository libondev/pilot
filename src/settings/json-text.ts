/** Pretty-printed JSON, or the parser's message: each caller decides whether that is worth an error. */
export const prettyJson = (text: string): { text: string } | { message: string } => {
  try {
    return { text: JSON.stringify(JSON.parse(text), null, 2) }
  } catch (cause) {
    return { message: cause instanceof Error ? cause.message : String(cause) }
  }
}
