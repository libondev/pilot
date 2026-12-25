export type TextSegment = {
  node: Text
  start: number
  end: number
}

export type TextChunk = {
  text: string
  segments: TextSegment[]
}

export type ChunkMatch = {
  startNode: Text
  startOffset: number
  endNode: Text
  endOffset: number
}

const SKIP_TAGS = new Set([
  'BUTTON',
  'SELECT',
  'INPUT',
  'TEXTAREA',
  'SCRIPT',
  'STYLE',
  'SVG',
  'NOSCRIPT',
  'TEMPLATE',
])

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HGROUP',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TD',
  'TFOOT',
  'TH',
  'THEAD',
  'TR',
  'UL',
])

const shouldSkipElement = (element: Element): boolean =>
  SKIP_TAGS.has(element.tagName.toUpperCase()) ||
  element.getAttribute('aria-hidden') === 'true' ||
  element.hasAttribute('data-chat-find-skip') ||
  element.classList.contains('pxd-code-block--header') ||
  element.classList.contains('pxd-code-block--tabs-bar') ||
  element.hasAttribute('data-chat-find-body')

const collectFromRoot = (root: Element, chunks: TextChunk[]) => {
  let parts: string[] = []
  let segments: TextSegment[] = []
  let length = 0

  const flush = () => {
    if (length === 0) {
      return
    }

    chunks.push({ text: parts.join(''), segments })
    parts = []
    segments = []
    length = 0
  }

  const walkChildren = (parent: Node) => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        const textNode = child as Text
        const value = textNode.data

        if (value.length > 0) {
          parts.push(value)
          segments.push({ node: textNode, start: length, end: length + value.length })
          length += value.length
        }

        continue
      }

      if (child.nodeType !== 1) {
        continue
      }

      const element = child as Element

      if (shouldSkipElement(element)) {
        continue
      }

      const tag = element.tagName.toUpperCase()

      if (tag === 'BR') {
        flush()
        continue
      }

      if (BLOCK_TAGS.has(tag)) {
        flush()
        walkChildren(element)
        flush()
        continue
      }

      walkChildren(element)
    }
  }

  walkChildren(root)
  flush()
}

export const collectBodyChunks = (container: ParentNode): TextChunk[] => {
  const chunks: TextChunk[] = []
  const roots = container.querySelectorAll('[data-chat-find-body]')

  for (const root of roots) {
    collectFromRoot(root, chunks)
  }

  return chunks
}

const segmentIndexAt = (segments: readonly TextSegment[], offset: number): number => {
  let low = 0
  let high = segments.length - 1

  while (low <= high) {
    const mid = (low + high) >>> 1
    const segment = segments[mid]!

    if (offset < segment.start) {
      high = mid - 1
    } else if (offset >= segment.end) {
      low = mid + 1
    } else {
      return mid
    }
  }

  return -1
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const findMatchesInChunks = (
  chunks: readonly TextChunk[],
  query: string,
  caseSensitive: boolean,
): ChunkMatch[] => {
  if (query.length === 0) {
    return []
  }

  const pattern = new RegExp(escapeRegExp(query), caseSensitive ? 'g' : 'gi')
  const matches: ChunkMatch[] = []

  for (const chunk of chunks) {
    pattern.lastIndex = 0
    let result = pattern.exec(chunk.text)

    while (result !== null) {
      const start = result.index
      const end = start + result[0].length
      const startIdx = segmentIndexAt(chunk.segments, start)
      const endIdx = segmentIndexAt(chunk.segments, end - 1)

      if (startIdx >= 0 && endIdx >= 0) {
        const startSegment = chunk.segments[startIdx]!
        const endSegment = chunk.segments[endIdx]!

        matches.push({
          startNode: startSegment.node,
          startOffset: start - startSegment.start,
          endNode: endSegment.node,
          endOffset: end - endSegment.start,
        })
      }

      result = pattern.exec(chunk.text)
    }
  }

  return matches
}

export const rangesFromMatches = (doc: Document, matches: readonly ChunkMatch[]): Range[] =>
  matches.map((match) => {
    const range = doc.createRange()
    range.setStart(match.startNode, match.startOffset)
    range.setEnd(match.endNode, match.endOffset)
    return range
  })
