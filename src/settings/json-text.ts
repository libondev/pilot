import type { Diagnostic } from '@codemirror/lint'

/** Pretty-printed JSON, or the parser's message: each caller decides whether that is worth an error. */
export const prettyJson = (text: string): { text: string } | { message: string } => {
  try {
    return { text: JSON.stringify(JSON.parse(text), null, 2) }
  } catch (cause) {
    return { message: cause instanceof Error ? cause.message : String(cause) }
  }
}

/** The reformatted text, or undefined when the input is not JSON at all. */
export const formattedJsonOf = (raw: string): string | undefined => {
  const formatted = prettyJson(raw)

  return 'text' in formatted ? formatted.text : undefined
}

/** Where an editor underline goes: the message is what the user reads, the span is where it sits. */
export type JsonProblem = { error: string; from: number; to: number }

/** The parser's `position N`, clamped to the text it describes. */
export const problemAt = (raw: string, error: string): JsonProblem => {
  const reported = /position (\d+)/.exec(error)
  const from = Math.min(reported ? Number(reported[1]) : 0, raw.length)

  return { error, from, to: Math.min(from + 1, raw.length) }
}

/** The first occurrence of a key, which is what a "this value is wrong" message points at. */
export const problemIn = (raw: string, key: string, error: string): JsonProblem => {
  const from = Math.max(raw.indexOf(key), 0)

  return { error, from, to: Math.min(from + key.length, raw.length) }
}

export const diagnosticsOf = (problem: JsonProblem | undefined): Diagnostic[] =>
  problem ? [{ from: problem.from, to: problem.to, message: problem.error, severity: 'error' }] : []
