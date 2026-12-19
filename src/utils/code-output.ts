import { prettyJson as parseJson } from '../settings/json-text.js'

/** What a code block needs for a tool's output: valid JSON is pretty-printed, anything else is text. */
type CodeOutput = {
  text: string
  language: string | undefined
}

export const prettyJson = (output: string): CodeOutput => {
  const formatted = parseJson(output)

  return 'text' in formatted
    ? { text: formatted.text, language: 'json' }
    : { text: output, language: undefined }
}
