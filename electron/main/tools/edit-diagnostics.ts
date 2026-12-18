import { isRecord } from '../../../shared/core/guards.js'
import { normalizeLineEndings } from '../../../shared/core/text-format.js'

/**
 * Argument normalization, fuzzy-match reporting and actionable error diagnostics for `edit`.
 */

type EditItem = {
  oldText: string
  newText: string
}

const normalizeEditItem = (value: unknown): unknown => {
  if (!isRecord(value)) {
    return value
  }

  if (typeof value.oldText === 'string' && typeof value.newText === 'string') {
    return value
  }

  if (typeof value.oldString === 'string' && typeof value.newString === 'string') {
    const { oldString, newString, ...rest } = value

    return { ...rest, oldText: oldString, newText: newString }
  }

  return value
}

const isEditItem = (value: unknown): value is EditItem =>
  isRecord(value) && typeof value.oldText === 'string' && typeof value.newText === 'string'

/**
 * Normalizes model quirks without mutating the caller's object: JSON-stringified `edits`, a single
 * edit object instead of an array, top-level `oldText`/`newText`, and `oldString`/`newString`
 * aliases from other tool conventions.
 */
export const normalizeEditArgs = (input: unknown): unknown => {
  if (!isRecord(input)) {
    return input
  }

  let editsSource: unknown = input.edits

  if (typeof editsSource === 'string') {
    try {
      editsSource = JSON.parse(editsSource)
    } catch {
      // Leave unparseable string for pi's validator to reject with its standard message.
    }
  }

  let edits: unknown[] | undefined

  if (Array.isArray(editsSource)) {
    edits = editsSource.map(normalizeEditItem)
  } else {
    const single = normalizeEditItem(editsSource)

    if (isEditItem(single)) {
      edits = [single]
    }
  }

  const topLevel = normalizeEditItem(input)

  if (isEditItem(topLevel)) {
    const {
      oldText: _oldText,
      newText: _newText,
      oldString: _oldString,
      newString: _newString,
      ...rest
    } = input

    return {
      ...rest,
      edits: [...(edits ?? []), { oldText: topLevel.oldText, newText: topLevel.newText }],
    }
  }

  return edits !== undefined ? { ...input, edits } : input
}

/** Matches pi's `normalizeForFuzzyMatch` so line lookup finds the same occurrences. */
const normalizeForFuzzyMatch = (text: string) =>
  text
    .normalize('NFKC')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ')

/** 1-based starting line numbers for every occurrence of `oldText` in `content`. */
export const findOccurrenceLines = (content: string, oldText: string): number[] => {
  const normalizedContent = normalizeForFuzzyMatch(normalizeLineEndings(content))
  const normalizedOld = normalizeForFuzzyMatch(normalizeLineEndings(oldText))

  if (!normalizedOld) {
    return []
  }

  const lines: number[] = []
  let line = 1
  let cursor = 0

  while (true) {
    const match = normalizedContent.indexOf(normalizedOld, cursor)

    if (match === -1) {
      break
    }

    for (let i = cursor; i < match; i += 1) {
      if (normalizedContent.charCodeAt(i) === 10) {
        line += 1
      }
    }

    lines.push(line)

    const next = match + normalizedOld.length

    for (let i = match; i < next; i += 1) {
      if (normalizedContent.charCodeAt(i) === 10) {
        line += 1
      }
    }

    cursor = next
  }

  return lines
}

const formatLineList = (lines: readonly number[]) => {
  const shown = lines.slice(0, 10)
  const rest = lines.length - shown.length

  return rest > 0 ? `${shown.join(', ')} (+${rest} more)` : shown.join(', ')
}

const leadingWhitespaceOf = (line: string) => /^[ \t]*/.exec(line)?.[0] ?? ''

const describeWhitespace = (ws: string): string => {
  if (!ws) {
    return 'no indent'
  }

  let tabs = 0

  for (let i = 0; i < ws.length; i += 1) {
    if (ws.charCodeAt(i) === 9) {
      tabs += 1
    }
  }

  const spaces = ws.length - tabs

  if (tabs > 0 && spaces === 0) {
    return `${tabs} ${tabs === 1 ? 'tab' : 'tabs'}`
  }

  if (spaces > 0 && tabs === 0) {
    return `${spaces} ${spaces === 1 ? 'space' : 'spaces'}`
  }

  return `${tabs}t+${spaces}s`
}

const maxPreviewLines = 6
const maxPreviewChars = 400
const maxClosestScanLines = 10_000
const maxClosestOldLines = 40

const formatSnippet = (lines: readonly string[], startLine: number): string => {
  const formatted = lines.slice(0, maxPreviewLines).map((text, i) => `  ${startLine + i}: ${text}`)

  if (lines.length > maxPreviewLines) {
    formatted.push(`  ... (${lines.length - maxPreviewLines} more lines)`)
  }

  const joined = formatted.join('\n')

  return joined.length > maxPreviewChars ? `${joined.slice(0, maxPreviewChars)}...` : joined
}

const lineSimilarity = (left: string, right: string): number => {
  if (left === right) {
    return 1
  }

  if (left.length < 2 || right.length < 2) {
    return 0
  }

  const bigrams = new Map<string, number>()

  for (let i = 0; i < left.length - 1; i += 1) {
    const pair = left.slice(i, i + 2)
    bigrams.set(pair, (bigrams.get(pair) ?? 0) + 1)
  }

  let shared = 0

  for (let i = 0; i < right.length - 1; i += 1) {
    const pair = right.slice(i, i + 2)
    const count = bigrams.get(pair)

    if (count) {
      shared += 1
      bigrams.set(pair, count - 1)
    }
  }

  return (2 * shared) / (left.length + right.length - 2)
}

/**
 * Explains why `oldText` missed in a valid UTF-8 file: either an exact match with different
 * indentation, or the closest matching block when similarity is high enough to be useful.
 */
export const diagnoseNotFound = (content: string, oldText: string): string | null => {
  const fileLines = normalizeLineEndings(content).split('\n')
  const oldLines = normalizeLineEndings(oldText).split('\n')

  if (oldLines.every((line) => line.trim() === '')) {
    return null
  }

  const trimmedFile = fileLines.map((line) => line.trim())
  const trimmedOld = oldLines.map((line) => line.trim())
  const indentMatches: number[] = []

  for (let start = 0; start <= trimmedFile.length - trimmedOld.length; start += 1) {
    if (trimmedOld.every((line, offset) => trimmedFile[start + offset] === line)) {
      indentMatches.push(start)
    }
  }

  if (indentMatches.length > 0) {
    const first = indentMatches[0]
    let diffDetail = ''

    for (let offset = 0; offset < oldLines.length; offset += 1) {
      const fileWs = leadingWhitespaceOf(fileLines[first + offset])
      const oldWs = leadingWhitespaceOf(oldLines[offset])

      if (fileWs !== oldWs) {
        diffDetail = ` (line ${first + offset + 1}: file has ${describeWhitespace(fileWs)}, oldText has ${describeWhitespace(oldWs)})`
        break
      }
    }

    const atLines = formatLineList(indentMatches.map((index) => index + 1))
    const snippet = formatSnippet(fileLines.slice(first, first + oldLines.length), first + 1)

    return `Hint: the same text exists with different indentation at line(s) ${atLines}${diffDetail}.\n${snippet}`
  }

  if (fileLines.length > maxClosestScanLines || oldLines.length > maxClosestOldLines) {
    return null
  }

  // Pick the longest line as an anchor on larger files to keep scanning sub-millisecond.
  let anchorOffset = 0

  for (let i = 1; i < trimmedOld.length; i += 1) {
    if (trimmedOld[i].length > trimmedOld[anchorOffset].length) {
      anchorOffset = i
    }
  }

  const anchor = trimmedOld[anchorOffset]
  const filterByAnchor = fileLines.length > 500 && anchor.length >= 4
  const probe = filterByAnchor ? anchor.slice(0, Math.min(anchor.length, 16)) : ''
  let bestStart = -1
  let bestScore = 0

  for (let start = 0; start <= trimmedFile.length - trimmedOld.length; start += 1) {
    if (filterByAnchor) {
      const anchorLine = trimmedFile[start + anchorOffset]

      if (!anchorLine.includes(probe) && lineSimilarity(anchorLine, anchor) < 0.5) {
        continue
      }
    }

    let total = 0

    for (let offset = 0; offset < trimmedOld.length; offset += 1) {
      total += lineSimilarity(trimmedFile[start + offset], trimmedOld[offset])
    }

    const score = total / trimmedOld.length

    if (score > bestScore) {
      bestScore = score
      bestStart = start
    }
  }

  if (bestStart === -1 || bestScore < 0.6) {
    return null
  }

  const startLine = bestStart + 1
  const endLine = bestStart + oldLines.length
  const range = startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`
  const snippet = formatSnippet(fileLines.slice(bestStart, endLine), startLine)

  return `Closest match at ${range} (${Math.round(bestScore * 100)}% similar):\n${snippet}`
}

/** The body lines of a text and whether it ended with a line break. */
const bodyOf = (text: string) => {
  const normalized = normalizeLineEndings(text)
  const trailing = normalized.endsWith('\n')

  return { lines: (trailing ? normalized.slice(0, -1) : normalized).split('\n'), trailing }
}

/** Maps newText's leading whitespace from oldText's indentation to the file's. */
const shiftNewText = (newText: string, oldBase: string, fileBase: string): string | null => {
  const { lines, trailing } = bodyOf(newText)
  let shifted: string[]

  if (fileBase.startsWith(oldBase)) {
    const extra = fileBase.slice(oldBase.length)

    shifted = lines.map((line) => (line.trim() === '' ? line : extra + line))
  } else if (oldBase.startsWith(fileBase)) {
    const strip = oldBase.length - fileBase.length

    if (
      lines.some((line) => {
        if (line.trim() === '') {
          return false
        }

        const whitespace = /^[ \t]*/.exec(line)?.[0].length ?? 0

        return whitespace < strip
      })
    ) {
      return null
    }

    shifted = lines.map((line) => (line.trim() === '' ? line : line.slice(strip)))
  } else {
    return null
  }

  return shifted.join('\n') + (trailing ? '\n' : '')
}

export type IndentationRepair = { oldText: string; newText: string; line: number }

/**
 * Finds `oldText` in the file when only its leading indentation differs; a single match is rewritten
 * to the file's exact text and newText is re-indented to the same base. Ambiguous matches are left
 * to the error diagnostics.
 */
export const repairIndentation = (
  content: string,
  oldText: string,
  newText: string,
): IndentationRepair | null => {
  const fileLines = normalizeLineEndings(content).split('\n')
  const old = bodyOf(oldText)

  if (old.lines.every((line) => line.trim() === '')) {
    return null
  }

  const fileKeys = fileLines.map((line) => normalizeForFuzzyMatch(line).trim())
  const oldKeys = old.lines.map((line) => normalizeForFuzzyMatch(line).trim())
  let matchStart = -1

  for (let start = 0; start <= fileKeys.length - oldKeys.length; start += 1) {
    if (oldKeys.every((line, offset) => fileKeys[start + offset] === line)) {
      if (matchStart !== -1) {
        return null
      }

      matchStart = start
    }
  }

  if (matchStart === -1) {
    return null
  }

  const firstOld = old.lines.findIndex((line) => line.trim() !== '')
  const oldBase = leadingWhitespaceOf(old.lines[firstOld])
  const fileBase = leadingWhitespaceOf(fileLines[matchStart + firstOld])
  const shifted = shiftNewText(newText, oldBase, fileBase)

  if (shifted === null) {
    return null
  }

  const block = fileLines.slice(matchStart, matchStart + old.lines.length).join('\n')
  const hasLineBreak = matchStart + old.lines.length < fileLines.length

  return {
    oldText: block + (old.trailing && hasLineBreak ? '\n' : ''),
    newText: shifted,
    line: matchStart + 1,
  }
}

/** The index of the edit that could not be found, for both single- and multi-edit errors. */
export const notFoundEditIndex = (message: string): number | null => {
  const multi = /^Could not find edits\[(\d+)\] in /.exec(message)

  if (multi) {
    return Number(multi[1])
  }

  return message.startsWith('Could not find the exact text in ') ? 0 : null
}

const editsOf = (params: unknown): EditItem[] => {
  const normalized = normalizeEditArgs(params)
  const edits = isRecord(normalized) ? normalized.edits : undefined

  return Array.isArray(edits) ? edits.filter(isEditItem) : []
}

/**
 * Returns a note when an edit succeeded via pi's fuzzy fallback (exact match missed), naming the
 * 1-based starting line(s) where trailing whitespace or Unicode punctuation differed.
 */
export const fuzzyMatchNote = (content: string, params: unknown): string | null => {
  const normalizedContent = normalizeLineEndings(content)
  const lines: number[] = []

  for (const edit of editsOf(params)) {
    if (normalizedContent.includes(normalizeLineEndings(edit.oldText))) {
      continue
    }

    const at = findOccurrenceLines(content, edit.oldText)[0]

    if (at !== undefined && !lines.includes(at)) {
      lines.push(at)
    }
  }

  if (lines.length === 0) {
    return null
  }

  lines.sort((a, b) => a - b)
  const where = lines.length === 1 ? `line ${lines[0]}` : `lines ${formatLineList(lines)}`

  return `[Note: matched ${where} via fuzzy matching (trailing whitespace or Unicode punctuation differences were ignored when matching).]`
}

const editIndexFromError = (
  message: string,
  multiPattern: RegExp,
  singlePattern: RegExp,
): number | null => {
  const multi = multiPattern.exec(message)

  if (multi) {
    return Number(multi[1])
  }

  return singlePattern.test(message) ? 0 : null
}

export const rewriteEditError = (
  message: string,
  params: unknown,
  lastContent: string | null,
): string => {
  if (message.includes('The replacement produced identical content.')) {
    return message.replace(
      ' This might indicate an issue with special characters or the text not existing as expected.',
      ' Ensure newText differs from oldText.',
    )
  }

  if (!lastContent) {
    return message
  }

  const duplicateIndex = editIndexFromError(
    message,
    /^Found \d+ occurrences of edits\[(\d+)\] in /,
    /^Found \d+ occurrences of the text in /,
  )

  if (duplicateIndex !== null) {
    const oldText = editsOf(params)[duplicateIndex]?.oldText

    if (typeof oldText !== 'string') {
      return message
    }

    const lines = findOccurrenceLines(lastContent, oldText)

    return lines.length >= 2
      ? message.replace(
          /\. (The text|Each oldText) must be unique\./,
          ` (at lines ${formatLineList(lines)}). $1 must be unique.`,
        )
      : message
  }

  const notFoundIndex = notFoundEditIndex(message)

  if (notFoundIndex !== null) {
    const oldText = editsOf(params)[notFoundIndex]?.oldText
    const hint = typeof oldText === 'string' ? diagnoseNotFound(lastContent, oldText) : null

    return hint ? `${message}\n${hint}` : message
  }

  return message
}
