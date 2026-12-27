import type { ChatMessage, ChatPicture, ChatSession } from '../../shared/chat/chat.js'
import type { Api, Message, Tool, UserMessage } from '@earendil-works/pi-ai'
import {
  readMessageImage,
  readPartImage,
  readSessionTranscript,
} from '../../shared/chat/chat-store.js'
import { imagesOf, outputImagePartsOf } from '../../shared/chat/chat.js'
import { isRecord } from '../../shared/core/guards.js'
import { prunedToolOutputOf } from './chat-prune.js'

/**
 * The messages a conversation actually sent, stored rather than rebuilt: the order of thinking blocks,
 * where a round ends and the declarations a load added are written here as the run sends them, so the
 * bytes a provider cached cannot drift. Pictures are named by the part that owns them, never base64.
 */

export type TranscriptEntry = {
  message: Message
  /** The part id of each image block in `message.content`, in block order. */
  images?: readonly string[]
}

/** A picture inside a stored message: the bytes live in `message_images`, keyed by this part id. */
type StoredImage = {
  type: 'image'
  partId?: string
  mimeType?: string
  data?: string
}

export type TranscriptReadOptions = {
  /** A model that cannot read pictures gets none: its adapter would reject the request outside. */
  images: boolean
  /** Messages at or below this seq replay their tool output as a placeholder. */
  pruneBefore: number
}

/**
 * The per-turn reminder rides the user turn it belongs to: an adapter that folds system messages into
 * the leading prompt would otherwise move the transcript — and end the cached prefix — every turn.
 */
export const withContext = (
  content: UserMessage['content'],
  context: string | undefined,
): UserMessage['content'] => {
  if (!context) {
    return content
  }

  if (typeof content !== 'string') {
    return [...content, { type: 'text', text: context }]
  }

  return content ? `${content}\n\n${context}` : context
}

// Sent with the next prompt, which is how "make it blue" reaches the model that drew the picture
const returnedImageNote = '[the image you returned in the previous reply]'

const isStoredImage = (value: unknown): value is StoredImage =>
  isRecord(value) && value.type === 'image'

/** Named, or carrying its bytes when no part was handed in: the column must never lose a picture. */
const storedBlockOf = (block: unknown, take: () => string | undefined): unknown => {
  if (!isStoredImage(block)) {
    return block
  }

  const partId = take()

  return partId === undefined
    ? { type: 'image', data: block.data, mimeType: block.mimeType }
    : { type: 'image', partId, mimeType: block.mimeType }
}

const storedMessageOf = (entry: TranscriptEntry): unknown => {
  const { message, images } = entry

  if (!('content' in message) || !Array.isArray(message.content)) {
    return message
  }

  let next = 0
  const content = message.content.map((block) =>
    storedBlockOf(block, () => {
      const partId = images?.[next]
      next += 1

      return partId
    }),
  )

  return { ...message, content }
}

/** The row's transcript column: null when the row contributed nothing to any request. */
export const encodeTranscript = (entries: readonly TranscriptEntry[]): string | null =>
  entries.length ? JSON.stringify(entries.map(storedMessageOf)) : null

export const encodeTranscriptEntry = (entry: TranscriptEntry): string =>
  JSON.stringify(storedMessageOf(entry))

export type TranscriptWriter = {
  /** The row's transcript for the entries sent so far, encoding only those new since the last call. */
  sent: (entries: readonly TranscriptEntry[]) => string | null
  /** The same with the in-flight answer appended as the last entry. */
  partial: (entries: readonly TranscriptEntry[], entry: TranscriptEntry) => string | null
}

/**
 * A run's own messages on top of what the row already held: a continue adds to the reply it continues.
 * The column is rewritten whole on every snapshot, so the body it shares between writes is built once
 * instead of re-parsing and re-encoding every entry sent so far.
 */
export const createTranscriptWriter = (current: string | null): TranscriptWriter => {
  // An open JSON array body: '[' plus the comma-joined entries, closed on each returned value
  let body = '['

  if (current) {
    try {
      const parsed: unknown = JSON.parse(current)

      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const json = JSON.stringify(entry)
          body = body === '[' ? `[${json}` : `${body},${json}`
        }
      }
    } catch {
      // Starting over would lose the only record of what was sent
      body = '['
    }
  }

  let encoded = 0
  let cachedSent: string | null | undefined

  const advance = (entries: readonly TranscriptEntry[]) => {
    if (encoded === entries.length) {
      return
    }

    cachedSent = undefined

    while (encoded < entries.length) {
      const json = encodeTranscriptEntry(entries[encoded]!)
      body = body === '[' ? `[${json}` : `${body},${json}`
      encoded += 1
    }
  }

  return {
    sent: (entries) => {
      advance(entries)

      if (cachedSent === undefined) {
        cachedSent = body === '[' ? null : `${body}]`
      }

      return cachedSent
    },
    partial: (entries, entry) => {
      advance(entries)
      const json = encodeTranscriptEntry(entry)

      return body === '[' ? `[${json}]` : `${body},${json}]`
    },
  }
}

/** A formatted list of entries on top of what the row already held, used for the one final write. */
export const appendedTranscript = (
  current: string | null,
  entries: readonly TranscriptEntry[],
): string | null => {
  const stored = entries.map(storedMessageOf)

  if (!current) {
    return stored.length ? JSON.stringify(stored) : null
  }

  let earlier: unknown[]

  try {
    const parsed: unknown = JSON.parse(current)
    earlier = Array.isArray(parsed) ? parsed : []
  } catch {
    // Starting over would lose the only record of what was sent
    earlier = []
  }

  return JSON.stringify([...earlier, ...stored])
}

const asMessage = (value: unknown): Message | undefined => {
  if (!isRecord(value) || typeof value.role !== 'string') {
    return undefined
  }

  const role = value.role

  if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'toolResult') {
    return undefined
  }

  return value as unknown as Message
}

/**
 * Pictures resolved from their part, thinking dropped for an adapter that would strip it, old output
 * replaced inside a pruned prefix. Each is a function of stored fields alone.
 */
const readMessageOf = (
  value: unknown,
  row: { id: string; seq: number },
  options: TranscriptReadOptions,
): Message | undefined => {
  const message = asMessage(value)

  if (!message) {
    return undefined
  }

  if (message.role === 'toolResult' && row.seq <= options.pruneBefore) {
    const text = message.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')

    return { ...message, content: [{ type: 'text', text: prunedToolOutputOf(text) }] }
  }

  if (!Array.isArray(message.content)) {
    return message
  }

  const content = message.content.flatMap((block) => {
    if (isStoredImage(block)) {
      if (!options.images) {
        return []
      }

      const image = block.partId ? readMessageImage(row.id, block.partId) : undefined

      if (image) {
        return [{ type: 'image' as const, data: image.data, mimeType: image.mimeType }]
      }

      // Bytes the row no longer has: the words around it still carry the turn
      return block.data
        ? [{ type: 'image' as const, data: block.data, mimeType: block.mimeType ?? 'image/png' }]
        : []
    }

    return [block]
  })

  // An image whose bytes are gone leaves nothing: the message is not part of the request
  if (content.length === 0) {
    return undefined
  }

  return { ...message, content } as Message
}

export const messagesOfTranscript = (
  raw: string | null,
  row: { id: string; seq: number },
  options: TranscriptReadOptions,
): Message[] => {
  if (!raw) {
    return []
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }

  if (!Array.isArray(parsed)) {
    return []
  }

  return parsed.flatMap((entry) => {
    const message = readMessageOf(entry, row, options)

    return message ? [message] : []
  })
}

const imageBlocks = (
  messageId: string,
  parts: readonly ChatPicture[],
): { blocks: { type: 'image'; data: string; mimeType: string }[]; ids: string[] } => {
  const blocks: { type: 'image'; data: string; mimeType: string }[] = []
  const ids: string[] = []

  for (const part of parts) {
    const image = readPartImage(messageId, part)

    if (image) {
      blocks.push({ type: 'image', data: image.data, mimeType: image.mimeType })
      ids.push(part.id)
    }
  }

  return { blocks, ids }
}

type PromptOptions = {
  images: boolean
  /** The reminder this turn carries, stored so a later read cannot re-announce it. */
  context?: string
  /** The reply that just ended, whose pictures the prompt after it sends back. */
  leading?: { messageId: string; parts: readonly ChatPicture[] }
}

/**
 * Built once when the run starts, and stored: the reminder, the pictures and the note about the
 * previous reply are frozen into the bytes that were sent.
 */
export const promptMessageOf = (message: ChatMessage, options: PromptOptions): TranscriptEntry => {
  const own = options.images ? imagesOf(message) : []
  const leading =
    options.images && options.leading
      ? imageBlocks(options.leading.messageId, options.leading.parts)
      : { blocks: [], ids: [] }
  const ownBlocks = imageBlocks(message.id, own)
  const content = withContext(
    [
      ...(leading.blocks.length
        ? [{ type: 'text' as const, text: returnedImageNote }, ...leading.blocks]
        : []),
      ...(message.content ? [{ type: 'text' as const, text: message.content }] : []),
      ...ownBlocks.blocks,
    ],
    options.context,
  )

  return {
    message: { role: 'user', content, timestamp: Date.parse(message.createdAt) || Date.now() },
    images: [...leading.ids, ...ownBlocks.ids],
  }
}

export const leadingReplyOf = (
  session: ChatSession,
  prompt: ChatMessage,
): { messageId: string; parts: readonly ChatPicture[] } | undefined => {
  const index = session.messages.findIndex((message) => message.id === prompt.id)

  for (let at = index - 1; at >= 0; at -= 1) {
    const message = session.messages[at]

    if (message.role === 'assistant') {
      const parts = outputImagePartsOf(message)

      return parts.length ? { messageId: message.id, parts } : undefined
    }
  }

  return undefined
}

/**
 * A reply whose run died before it wrote a transcript: its words are all that can be known.
 */
export const replyFallbackOf = (
  message: ChatMessage,
  provider: { id: string; protocol: string },
  modelId: string,
): Message[] => {
  if (!message.content) {
    return []
  }

  return [
    {
      role: 'assistant',
      content: [{ type: 'text', text: message.content }],
      // The api is only metadata on a replayed turn; the protocol is what an adapter checks
      api: provider.protocol as Api,
      provider: provider.id,
      model: modelId,
      usage: {
        input: message.usage?.input ?? 0,
        output: message.usage?.output ?? 0,
        cacheRead: message.usage?.cacheRead ?? 0,
        cacheWrite: message.usage?.cacheWrite ?? 0,
        totalTokens: message.usage?.totalTokens ?? 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.parse(message.createdAt) || Date.now(),
    },
  ]
}

/** Every stored transcript of a conversation, by message id. */
export const transcriptsOf = (sessionId: string): Map<string, string | null> =>
  readSessionTranscript(sessionId)

/** Tool declarations the replayed messages declare through earlier loads, in first-load order. */
export const declaredToolsOf = (messages: readonly Message[]): Tool[] => {
  const tools = new Map<string, Tool>()

  for (const message of messages) {
    if (message.role !== 'system' || !message.toolsAdded) {
      continue
    }

    for (const tool of message.toolsAdded) {
      tools.set(tool.name, tool)
    }
  }

  return [...tools.values()]
}

/** Tool names the replayed transcript declares through earlier loads. */
export const loadedToolsOf = (messages: readonly Message[]): string[] =>
  declaredToolsOf(messages).map((tool) => tool.name)
