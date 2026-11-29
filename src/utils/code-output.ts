/** What a code block needs for a tool's output: valid JSON is pretty-printed, anything else is text. */
export type CodeOutput = {
  text: string
  language: string | undefined
}

export const prettyJson = (output: string): CodeOutput => {
  try {
    return { text: JSON.stringify(JSON.parse(output), null, 2), language: 'json' }
  } catch {
    return { text: output, language: undefined }
  }
}
