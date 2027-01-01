import type { ChatMessage } from '../../../../shared/chat/chat.js'
import {
  autoCloseMarkdown,
  createMarkdownParser,
  createSerializedMarkdownParser,
  type ComarkParseFn,
  type ComarkPlugin,
  type MarkdownDocument,
  type MarkdownExitPlugin,
  type ParserOptions,
} from 'comark'
import html from 'comark/plugins/html'
import linkify from 'comark/plugins/linkify'
import security from 'comark/plugins/security'
import taskList from 'comark/plugins/task-list'
import { isWakeupMessage, promptTextOf } from '../../../../shared/chat/chat.js'
import { cjkEmphasis } from './cjk-emphasis.js'

const fileUrlPattern = /^file:\/\//i

/**
 * markdown-exit blocks `file:` by default; allow `file://` URLs through so `MarkdownLink`
 * can open them in Pilot's preview panel while keeping `javascript:`, `vbscript:` and `data:` blocked.
 */
const fileProtocolPlugin: MarkdownExitPlugin = (md) => {
  const previous = md.validateLink.bind(md)

  md.validateLink = (url: string) => fileUrlPattern.test(url.trim()) || previous(url)
}

const fileProtocol: ComarkPlugin = {
  name: 'file-protocol',
  markdownItPlugins: [fileProtocolPlugin],
}

// Comark's default security() leaves blockedTags empty, letting raw tags into the renderer DOM.
const blockedTags = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'meta', 'link', 'base']

const markdownParserOptions: ParserOptions = {
  registerDefaultPlugins: false,
  headingIds: false,
  plugins: [linkify(), html(), taskList(), cjkEmphasis, fileProtocol, security({ blockedTags })],
}

const maxCacheEntries = 512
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

type StreamedSlot = {
  text: string
  frozen: readonly MarkdownDocument[]
  tail: MarkdownDocument
  combined?: MarkdownDocument
}

const staticCache = new Map<string, MarkdownDocument>()
const staticPending = new Map<string, Promise<MarkdownDocument>>()
// Latest streaming AST per mounted instance so `#items` can read it before `#footer` unmounts.
const streamedSlots = new Map<symbol, StreamedSlot>()

const materializeSlot = (slot: StreamedSlot): MarkdownDocument => {
  if (slot.combined) {
    return slot.combined
  }

  if (!slot.frozen.length) {
    slot.combined = slot.tail
    return slot.tail
  }

  slot.combined = {
    nodes: [...slot.frozen.flatMap((doc) => doc.nodes), ...slot.tail.nodes],
    frontmatter: slot.frozen[0]?.frontmatter ?? slot.tail.frontmatter,
    meta: slot.tail.meta,
  }

  return slot.combined
}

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
    return hit
  }

  for (const slot of streamedSlots.values()) {
    if (slot.text === key) {
      return materializeSlot(slot)
    }
  }

  return undefined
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

export const setStreamedMarkdown = (
  token: symbol,
  source: string,
  tail: MarkdownDocument,
  frozen: readonly MarkdownDocument[] = [],
): void => {
  const key = source.trim()

  if (!key) {
    streamedSlots.delete(token)
    return
  }

  streamedSlots.set(token, { text: key, frozen, tail })
}

export const promoteStreamedMarkdown = (token: symbol, expectedText?: string): void => {
  const slot = streamedSlots.get(token)

  streamedSlots.delete(token)

  if (!slot) {
    return
  }

  if (expectedText !== undefined && slot.text !== expectedText.trim()) {
    return
  }

  primeStaticMarkdownCache(slot.text, materializeSlot(slot))
}

export const clearStreamedMarkdown = (token: symbol): void => {
  streamedSlots.delete(token)
}

export const primeStaticMarkdownCache = (source: string, doc: MarkdownDocument): void => {
  const key = source.trim()

  if (!key || staticCache.has(key)) {
    return
  }

  remember(key, doc)
}

export const initialWarmMaxChars = 12_000

type WarmMarkdownOptions = {
  tailCount?: number
  maxTexts?: number
  maxChars?: number
}

const collectMarkdownTexts = (
  messages: readonly ChatMessage[],
  options: WarmMarkdownOptions = {},
): string[] => {
  const texts: string[] = []
  const seen = new Set<string>()
  const maxTexts = options.maxTexts ?? Number.POSITIVE_INFINITY
  const maxChars = options.maxChars ?? Number.POSITIVE_INFINITY
  const start = options.tailCount ? Math.max(0, messages.length - options.tailCount) : 0
  let totalChars = 0
  let stopped = false

  const add = (raw: string) => {
    if (stopped || texts.length >= maxTexts) {
      return
    }

    const text = raw.trim()

    if (!text || seen.has(text)) {
      return
    }

    if (seen.size > 0 && totalChars + text.length > maxChars) {
      stopped = true
      return
    }

    seen.add(text)
    totalChars += text.length

    if (!getCachedMarkdown(text)) {
      texts.push(text)
    }
  }

  for (let i = messages.length - 1; i >= start && texts.length < maxTexts && !stopped; i -= 1) {
    const message = messages[i]!

    if (message.role === 'user') {
      if (!isWakeupMessage(message)) {
        add(promptTextOf(message))
      }

      continue
    }

    if (message.parts?.length) {
      for (
        let j = message.parts.length - 1;
        j >= 0 && texts.length < maxTexts && !stopped;
        j -= 1
      ) {
        const part = message.parts[j]!

        if (part.type === 'text') {
          add(part.displayText ?? part.text)
        } else if (part.type === 'prompt') {
          add(part.display || part.text)
        }
      }

      continue
    }

    add(message.content)
  }

  return texts
}

export const warmMessagesMarkdown = async (
  messages: readonly ChatMessage[],
  options?: WarmMarkdownOptions,
): Promise<void> => {
  const texts = collectMarkdownTexts(messages, options)

  if (!texts.length) {
    return
  }

  await Promise.all(texts.map((text) => parseStaticMarkdown(text).catch(() => undefined)))
}

export const warmSessionMarkdown = (messages: readonly ChatMessage[], tailCount?: number): void => {
  const options: WarmMarkdownOptions = tailCount
    ? { tailCount, maxTexts: 6 }
    : { maxChars: initialWarmMaxChars }

  for (const text of collectMarkdownTexts(messages, options)) {
    void parseStaticMarkdown(text)
  }
}

export const clearStaticMarkdownCache = (): void => {
  staticCache.clear()
  staticPending.clear()
  streamedSlots.clear()
}
