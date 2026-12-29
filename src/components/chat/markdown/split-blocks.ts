/** Below this length a full streaming re-parse is cheap enough to keep as a single AST. */
export const STREAM_BLOCK_THRESHOLD = 2000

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
