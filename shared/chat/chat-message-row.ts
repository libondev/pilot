import type { ChatPart, ChatRole, ChatUsage } from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { parseChatUsageContext, parseChatUsageTotals, persistedPartOf } from './chat.js'

export type MessageRow = {
  id: string
  seq: number
  role: ChatRole
  provider_id: string | null
  model_id: string | null
  parts: string | null
  transcript: string | null
  display: string | null
  parts_len?: number | null
  shown_len?: number | null
  toc_preview?: string | null
  image_count?: number | null
  tool_call_count?: number | null
  created_at: string
  error: string | null
  interrupted: number
  stopped: number
  truncated: number
  finished: number
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  total_tokens: number | null
  context_breakdown: string | null
  usage_totals: string | null
  duration_ms: number | null
  response_ms: number | null
  ttft_ms: number | null
  variant_index: number
  variant_count: number
}

export const parseJsonArray = (raw: string | null): unknown[] | undefined => {
  if (!raw) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(raw)

    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export const usageOf = (row: MessageRow): ChatUsage | undefined => {
  const stored = [
    row.input_tokens,
    row.output_tokens,
    row.cache_read_tokens,
    row.cache_write_tokens,
    row.total_tokens,
  ]
  const totals = parseChatUsageTotals(row.usage_totals)

  // A reply a tool spent tokens on has totals but no request of its own to fill the columns
  if (stored.every((value) => value === null) && !totals) {
    return undefined
  }

  const context = parseChatUsageContext(row.context_breakdown)

  return {
    input: row.input_tokens ?? 0,
    output: row.output_tokens ?? 0,
    cacheRead: row.cache_read_tokens ?? 0,
    cacheWrite: row.cache_write_tokens ?? 0,
    totalTokens: row.total_tokens ?? 0,
    ...(context ? { context } : {}),
    ...(totals ? { totals } : {}),
  }
}

/** A tool's own pictures and a picture part both land in `message_images`; other parts carry none. */
const picturesOf = (part: ChatPart) => {
  if (part.type === 'tool') {
    return part.images ?? []
  }

  if (part.type === 'image' || part.type === 'output-image') {
    return [part]
  }

  if (part.type === 'prompt') {
    return part.images ?? []
  }

  return []
}

/**
 * Moves embedded picture bytes to `message_images`. `replace` drops existing image rows first;
 * `merge` only inserts new ones so streaming snapshots skip redundant blob writes and lookups.
 */
export const storePartImages = (
  db: DatabaseSync,
  messageId: string,
  parts: readonly ChatPart[],
  mode: 'merge' | 'replace',
): void => {
  if (mode === 'replace') {
    db.prepare('delete from message_images where message_id = ?').run(messageId)
  }

  const pictures = parts.flatMap(picturesOf).filter((picture) => picture.data !== undefined)

  if (!pictures.length) {
    return
  }

  const existing = new Set(
    (
      db.prepare('select part_id from message_images where message_id = ?').all(messageId) as {
        part_id: string
      }[]
    ).map((row) => row.part_id),
  )
  const insert = db.prepare(
    'insert into message_images (message_id, part_id, mime_type, bytes) values (?, ?, ?, ?)',
  )

  for (const picture of pictures) {
    if (existing.has(picture.id)) {
      continue
    }

    insert.run(messageId, picture.id, picture.mimeType, Buffer.from(picture.data!, 'base64'))
    existing.add(picture.id)
  }
}

/**
 * A picture's bytes move to `message_images` and the JSON keeps the reference. `replace` drops the image
 * rows first; `merge` only adds what is new, so a snapshot does not rewrite a picture every tick.
 */
export const storeParts = (
  db: DatabaseSync,
  messageId: string,
  parts: readonly ChatPart[],
  mode: 'merge' | 'replace',
): string | null => {
  storePartImages(db, messageId, parts, mode)

  const refs = parts.map(persistedPartOf)

  return refs.length ? JSON.stringify(refs) : null
}
