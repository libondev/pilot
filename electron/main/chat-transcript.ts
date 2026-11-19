import type { ChatMessage, ChatPicture, ChatSession } from '../../shared/chat/chat.js'
import type { Api, Message, UserMessage } from '@earendil-works/pi-ai'
import {
  readMessageImage,
  readPartImage,
  readSessionTranscript,
} from '../../shared/chat/chat-store.js'
import { imagesOf, outputImagePartsOf } from '../../shared/chat/chat.js'
import { prunedToolOutput } from './chat-prune.js'

/**
 * The messages a conversation actually sent, stored rather than rebuilt.
 *
 * A request is not derived from the parts a reply is made of: the order of thinking blocks, the point
 * where one round ends and the next begins, the turn a continue sends and the tool declarations a
 * load added are all written down here as the run sends them. Replaying is a read, so the bytes a
 * provider cached cannot drift from the bytes the next turn sends — no matter which part types, round
 * shapes or block kinds a later feature adds.
 *
 * One row's transcript holds what that row contributed, in order: a prompt its own user message, a
 * reply its rounds with their tool results. Pictures are named by the part that owns the bytes, so
 * the column never carries base64 and a copy of a row keeps its history.
 */

/** One message as it goes into the column: the wire object, plus the parts that own its pictures. */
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

/** Where a transcript is read back for: the model's tastes, and where the conversation prunes. */
export type TranscriptReadOptions = {
  /** A model that cannot read pictures gets none: its adapter would reject the request outside. */
  images: boolean
  /** Messages at or below this seq replay their tool output as a placeholder. */
  pruneBefore: number
  /** Anthropic-style providers need a signed thinking block back; an OpenAI-shaped adapter strips it. */
  stripThinking: boolean
}

/**
 * The per-turn reminder rides the user turn it belongs to. An adapter with no mid-conversation system
 * message folds every system message into the leading prompt, so a reminder sent as one would move
 * the whole transcript — and end the provider's cached prefix — on every turn.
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
export const returnedImageNote = '[the image you returned in the previous reply]'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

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

/** A run's own messages on top of what the row already held: a continue adds to the reply it continues. */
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
    // A column that cannot be parsed is the only record of what was sent; starting over is worse
    // than appending to nothing, so the run's own messages are all that is written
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
 * A stored message as the request needs it: pictures resolved back from their part, thinking dropped
 * for an adapter that would strip it anyway, and old tool output replaced inside a pruned prefix.
 * Each of the three is a function of stored fields alone, so the same row replays the same bytes.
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
    return { ...message, content: [{ type: 'text', text: prunedToolOutput }] }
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

    if (options.stripThinking && isRecord(block) && block.type === 'thinking') {
      return []
    }

    return [block]
  })

  // A block that was only thinking leaves nothing for an adapter that strips it: the message it was
  // is not part of this request at all
  if (content.length === 0) {
    return undefined
  }

  return { ...message, content } as Message
}

/** The messages one row contributed, in the order it sent them. */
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

/** One prompt's pictures as blocks, in the order the message carries them. */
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

export type PromptOptions = {
  images: boolean
  /** The reminder this turn carries, stored so a later read cannot re-announce it. */
  context?: string
  /** The reply that just ended, whose pictures the prompt after it sends back. */
  leading?: { messageId: string; parts: readonly ChatPicture[] }
}

/**
 * A prompt row as the request sends it. Built once, at the moment the run starts, and stored: the
 * reminder, the pictures and the note about the previous reply are all frozen into the bytes that
 * were sent instead of being recomputed from the row on every later turn.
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

/** The reply whose pictures a prompt sends back: the nearest one above it. */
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
 * A reply row from before its transcript was stored, or one whose run died before it wrote any: its
 * words are all that can be known, so the model reads the answer without the steps that made it.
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
