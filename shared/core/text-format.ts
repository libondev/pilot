/** A Windows editor may save a text file with a BOM; the parser wants the text that follows it. */
export const stripBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

export const normalizeLineEndings = (text: string) => text.replace(/\r\n?/g, '\n')

/** A markdown file may open with YAML frontmatter: the block between the rules, and what follows it.
 * Both are normalised and BOM-free, so a reader never has to strip either again. */
export const splitFrontmatter = (text: string): { head: string; body: string } => {
  const normalized = normalizeLineEndings(stripBom(text))

  if (!normalized.startsWith('---')) {
    return { head: '', body: normalized }
  }

  const end = normalized.indexOf('\n---', 3)

  if (end === -1) {
    return { head: '', body: normalized }
  }

  return { head: normalized.slice(4, end), body: normalized.slice(end + 4).trim() }
}

/** The markdown a file carries below its frontmatter; the block itself is metadata, not content. */
export const stripFrontmatter = (text: string) => splitFrontmatter(text).body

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
