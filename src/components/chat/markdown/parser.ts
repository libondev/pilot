import {
  autoCloseMarkdown,
  createMarkdownParser,
  createSerializedMarkdownParser,
  type ComarkParseFn,
  type MarkdownDocument,
} from 'comark'
import { markdownParserOptions } from './options.js'

const maxCacheEntries = 256
const maxCachedLength = 100_000

const emptyMarkdownDocument: MarkdownDocument = Object.freeze({
  nodes: [],
  frontmatter: {},
  meta: {},
})

let staticParser: ComarkParseFn | undefined

const getStaticParser = (): ComarkParseFn => {
  staticParser ??= createMarkdownParser({
    ...markdownParserOptions,
    autoClose: false,
  })

  return staticParser
}

const streamingAutoClose = (markdown: string, streaming?: boolean): string =>
  streaming
    ? autoCloseMarkdown(markdown, {
        frontmatter: false,
        syntax: false,
        attributes: false,
        math: false,
        dropTrailingOpeners: true,
      })
    : markdown

const staticCache = new Map<string, MarkdownDocument>()
const staticPending = new Map<string, Promise<MarkdownDocument>>()

const remember = (key: string, doc: MarkdownDocument): void => {
  if (key.length > maxCachedLength) {
    return
  }

  staticCache.delete(key)
  staticCache.set(key, doc)

  if (staticCache.size > maxCacheEntries) {
    const oldest = staticCache.keys().next().value

    if (oldest !== undefined) {
      staticCache.delete(oldest)
    }
  }
}

export const getCachedMarkdown = (source: string): MarkdownDocument | undefined => {
  const key = source.trim()

  if (!key) {
    return emptyMarkdownDocument
  }

  const hit = staticCache.get(key)

  if (hit) {
    staticCache.delete(key)
    staticCache.set(key, hit)
  }

  return hit
}

export const parseStaticMarkdown = (source: string): Promise<MarkdownDocument> => {
  const key = source.trim()

  if (!key) {
    return Promise.resolve(emptyMarkdownDocument)
  }

  const cached = getCachedMarkdown(key)

  if (cached) {
    return Promise.resolve(cached)
  }

  const pending = staticPending.get(key)

  if (pending) {
    return pending
  }

  const task = getStaticParser()(key, { streaming: false })
    .then((doc) => {
      remember(key, doc)
      return doc
    })
    .finally(() => {
      staticPending.delete(key)
    })

  staticPending.set(key, task)

  return task
}

export const createStreamingMarkdownParser = (): ComarkParseFn =>
  createSerializedMarkdownParser({
    ...markdownParserOptions,
    autoClose: streamingAutoClose,
  })

export const clearStaticMarkdownCache = (): void => {
  staticCache.clear()
  staticPending.clear()
}
