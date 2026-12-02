import type { ChatSource } from './chat.js'

/**
 * Reads the pages a web tool returned out of its text output, which stays the only source of truth: the
 * cards beside a call are derived from it. The formats live in `electron/main/tools/web-search.ts` and
 * `web-fetch.ts`; anything that does not match draws no cards.
 */

const webSearchName = 'web_search'
const webFetchName = 'web_fetch'

const numberedLine = /^\d+\.\s+(.*)$/
const urlLine = /^\s{3}(https?:\/\/\S+)\s*$/
const publishedLine = /^\s{3}Published:\s*(.+)$/
const indentedLine = /^\s{3}\S/
const fetchUrlLine = /^URL:\s*(\S+)\s*$/
const fetchTitleLine = /^Title:\s*(.*)$/

const clean = (text: string) => text.replace(/\s+/g, ' ').trim()

const searchSources = (output: string): ChatSource[] => {
  if (!output.startsWith('Web search results')) {
    return []
  }

  const sources: ChatSource[] = []
  let current: ChatSource | undefined
  let snippet: string[] = []

  const flush = () => {
    if (!current) {
      return
    }

    const text = clean(snippet.join(' '))

    if (text) {
      current.snippet = text
    }

    if (current.url) {
      sources.push(current)
    }

    current = undefined
    snippet = []
  }

  for (const line of output.split('\n')) {
    const numbered = numberedLine.exec(line)

    if (numbered) {
      flush()
      current = { title: clean(numbered[1]) || 'Untitled', url: '' }
      continue
    }

    if (!current) {
      continue
    }

    const url = urlLine.exec(line)

    if (url) {
      current.url = url[1]
      continue
    }

    const published = publishedLine.exec(line)

    if (published) {
      current.publishedAt = clean(published[1])
      continue
    }

    if (indentedLine.test(line)) {
      snippet.push(line.trim())
    }
  }

  flush()

  return sources
}

const fetchSource = (output: string): ChatSource[] => {
  const [head = ''] = output.split('\n\n')
  const lines = head.split('\n')
  const url = lines.map((line) => fetchUrlLine.exec(line)).find(Boolean)?.[1]

  if (!url) {
    return []
  }

  const title = lines.map((line) => fetchTitleLine.exec(line)).find(Boolean)?.[1]

  return [{ title: clean(title ?? '') || url, url }]
}

/** Duplicate URLs collapse: two cards for one page would read as two answers. */
export const sourcesOf = (
  toolName: string,
  output: string | undefined,
): ChatSource[] | undefined => {
  if (!output) {
    return undefined
  }

  let found: ChatSource[] = []

  if (toolName === webSearchName) {
    found = searchSources(output)
  } else if (toolName === webFetchName) {
    found = fetchSource(output)
  }

  const seen = new Set<string>()
  const unique = found.filter((source) => {
    if (seen.has(source.url)) {
      return false
    }

    seen.add(source.url)

    return true
  })

  return unique.length ? unique : undefined
}
