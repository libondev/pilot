/** A Windows editor may save a text file with a BOM; the parser wants the text that follows it. */
export const stripBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

export const normalizeLineEndings = (text: string) => text.replace(/\r\n?/g, '\n')

/**
 * The line ending a file already uses, so an edit does not turn the document into mixed endings.
 * CRLF wins only when it is at least half of all breaks, which keeps a mostly-LF file on LF.
 */
export const dominantLineEnding = (text: string): '\r\n' | '\n' => {
  let crlf = 0
  let lf = 0

  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) !== 10) {
      continue
    }

    if (i > 0 && text.charCodeAt(i - 1) === 13) {
      crlf += 1
    } else {
      lf += 1
    }
  }

  return crlf > 0 && crlf >= lf ? '\r\n' : '\n'
}
