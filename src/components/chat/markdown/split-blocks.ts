import type { MarkdownDocument } from 'comark'

/** Below this length a full streaming re-parse is cheap enough to keep as a single AST. */
export const STREAM_BLOCK_THRESHOLD = 2000

export type FrozenBlockTrail = 'heading' | 'hr'

const headingTags = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

/** Classifies a chunk's trailing node so cross-chunk heading/hr spacing matches a single AST. */
export const trailingBlockKind = (doc: MarkdownDocument): FrozenBlockTrail | undefined => {
  const last = doc.nodes.at(-1)

  if (!Array.isArray(last) || typeof last[0] !== 'string') {
    return undefined
  }

  if (headingTags.has(last[0])) {
    return 'heading'
  }

  return last[0] === 'hr' ? 'hr' : undefined
}

/** Returns true when two frozen chunk text lists match element-for-element. */
export const sameFrozenTexts = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((chunk, index) => chunk === right[index])

const fenceOpenPattern = /^ {0,3}(`{3,}|~{3,})/
const mathFencePattern = /^ {0,3}\$\$\s*$/

/**
 * Splits long streaming markdown into immutable completed top-level blocks and a mutable tail.
 * Never splits inside fenced code blocks or `$$` display math blocks.
 */
export const splitStreamingMarkdown = (text: string): { frozen: string[]; tail: string } => {
  if (text.length <= STREAM_BLOCK_THRESHOLD) {
    return { frozen: [], tail: text }
  }

  const lines = text.split('\n')
  const splitStarts: number[] = []
  let fenceChar = ''
  let fenceLength = 0
  let inMath = false
  let offset = 0
  let sawNonEmptyInBlock = false

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const lineEnd = offset + line.length + (i < lines.length - 1 ? 1 : 0)

    if (fenceChar) {
      const closePattern = new RegExp(`^ {0,3}${fenceChar}{${fenceLength},}\\s*$`)

      if (closePattern.test(line)) {
        fenceChar = ''
        fenceLength = 0
      }

      offset = lineEnd
      continue
    }

    if (inMath) {
      if (mathFencePattern.test(line)) {
        inMath = false
      }

      offset = lineEnd
      continue
    }

    const fenceMatch = fenceOpenPattern.exec(line)

    if (fenceMatch) {
      fenceChar = fenceMatch[1]![0]!
      fenceLength = fenceMatch[1]!.length
      sawNonEmptyInBlock = true
      offset = lineEnd
      continue
    }

    if (mathFencePattern.test(line)) {
      inMath = true
      sawNonEmptyInBlock = true
      offset = lineEnd
      continue
    }

    if (line.trim() === '') {
      if (sawNonEmptyInBlock) {
        splitStarts.push(lineEnd)
        sawNonEmptyInBlock = false
      }
    } else {
      sawNonEmptyInBlock = true
    }

    offset = lineEnd
  }

  // Keep at least the trailing non-empty block mutable in `tail`.
  const blocks: string[] = []
  let start = 0

  for (const nextStart of splitStarts) {
    const chunk = text.slice(start, nextStart).trimEnd()

    if (chunk) {
      blocks.push(chunk)
    }

    start = nextStart
  }

  const tail = text.slice(start).trimStart()

  if (!tail && blocks.length > 0) {
    return { frozen: blocks.slice(0, -1), tail: blocks[blocks.length - 1]! }
  }

  return { frozen: blocks, tail }
}
