import type { MessageRow } from './chat-message-row.js'
import type { ChatPart, ChatUsage } from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { AppError } from '../core/app-error.js'
import { dropCompactionCovering } from './chat-compaction-store.js'
import { chatDatabase, transaction } from './chat-db.js'
import { assertSessionId } from './chat-ids.js'
import { ensureSessionIdle } from './chat-lease.js'
import { storeParts, usageOf } from './chat-message-row.js'
import { messageMetaOf, parseChatParts } from './chat.js'

export type ReplySnapshot = {
  createdAt: string
  variantCount: number
  providerId?: string
  modelId?: string
  parts?: ChatPart[]
  /** An archived answer comes back with the history it had. */
  transcript?: string
  error?: string
  interrupted?: boolean
  stopped?: boolean
  truncated?: boolean
  usage?: ChatUsage
  durationMs?: number
  responseMs?: number
  ttftMs?: number
}

export const parseSnapshot = (text: string): ReplySnapshot | undefined => {
  try {
    const value = JSON.parse(text) as Partial<ReplySnapshot>

    if (typeof value?.createdAt !== 'string') {
      return undefined
    }

    return {
      createdAt: value.createdAt,
      variantCount: typeof value.variantCount === 'number' ? value.variantCount : 1,
      ...(typeof value.providerId === 'string' ? { providerId: value.providerId } : {}),
      ...(typeof value.modelId === 'string' ? { modelId: value.modelId } : {}),
      ...(Array.isArray(value.parts) ? { parts: value.parts as ChatPart[] } : {}),
      ...(typeof value.transcript === 'string' ? { transcript: value.transcript } : {}),
      ...(typeof value.error === 'string' ? { error: value.error } : {}),
      ...(value.interrupted ? { interrupted: true } : {}),
      ...(value.stopped ? { stopped: true } : {}),
      ...(value.truncated ? { truncated: true } : {}),
      ...(value.usage && typeof value.usage === 'object'
        ? { usage: value.usage as ChatUsage }
        : {}),
      ...(typeof value.durationMs === 'number' ? { durationMs: value.durationMs } : {}),
      ...(typeof value.responseMs === 'number' ? { responseMs: value.responseMs } : {}),
      ...(typeof value.ttftMs === 'number' ? { ttftMs: value.ttftMs } : {}),
    }
  } catch {
    return undefined
  }
}

const snapshotOf = (row: MessageRow): ReplySnapshot => {
  const usage = usageOf(row)

  return {
    createdAt: row.created_at,
    variantCount: row.variant_count,
    ...(row.provider_id ? { providerId: row.provider_id } : {}),
    ...(row.model_id ? { modelId: row.model_id } : {}),
    ...(row.parts ? { parts: parseChatParts(row.parts) ?? [] } : {}),
    ...(row.transcript ? { transcript: row.transcript } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.interrupted ? { interrupted: true } : {}),
    ...(row.stopped ? { stopped: true } : {}),
    ...(row.truncated ? { truncated: true } : {}),
    ...(usage ? { usage } : {}),
    ...(typeof row.duration_ms === 'number' ? { durationMs: row.duration_ms } : {}),
    ...(typeof row.response_ms === 'number' ? { responseMs: row.response_ms } : {}),
    ...(typeof row.ttft_ms === 'number' ? { ttftMs: row.ttft_ms } : {}),
  }
}

/** The prompt a reply answers: the nearest user row above it, which survives a regenerate. */
export const promptIdOf = (db: DatabaseSync, sessionId: string, seq: number) => {
  const row = db
    .prepare(
      `select id from messages where session_id = ? and seq < ? and role = 'user'
       order by seq desc limit 1`,
    )
    .get(sessionId, seq) as { id: string } | undefined

  return row?.id
}

/** An empty answer is not worth a snapshot: nothing to go back to, and it would render as a broken version. */
export const archiveReply = (
  db: DatabaseSync,
  sessionId: string,
  promptId: string,
  row: MessageRow,
) => {
  if (!row.parts && !row.error && !row.stopped && !row.interrupted && !row.truncated) {
    return
  }

  db.prepare(
    `insert into reply_variants
       (session_id, prompt_id, variant_index, variant_count, archived_at, snapshot,
        provider_id, model_id, used_at, usage_totals)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (session_id, prompt_id, variant_index) do update set
       variant_count = excluded.variant_count,
       archived_at = excluded.archived_at,
       snapshot = excluded.snapshot,
       provider_id = excluded.provider_id,
       model_id = excluded.model_id,
       used_at = excluded.used_at,
       usage_totals = excluded.usage_totals`,
  ).run(
    sessionId,
    promptId,
    row.variant_index,
    row.variant_count,
    new Date().toISOString(),
    JSON.stringify(snapshotOf(row)),
    row.provider_id,
    row.model_id,
    row.created_at,
    row.usage_totals,
  )
}

/** Its picture rows are kept, hence `merge`. */
const applySnapshot = (db: DatabaseSync, messageId: string, snapshot: ReplySnapshot) => {
  const usage = snapshot.usage
  const parts = snapshot.parts ?? []
  const meta = messageMetaOf('assistant', parts)

  db.prepare(
    `update messages set parts = ?, transcript = ?, provider_id = ?, model_id = ?, error = ?,
         interrupted = ?, stopped = ?, truncated = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?,
         cache_write_tokens = ?, total_tokens = ?, context_breakdown = ?, usage_totals = ?,
         duration_ms = ?, response_ms = ?, ttft_ms = ?, created_at = ?, finished = 1,
         shown_len = ?, toc_preview = ?, image_count = ?, tool_call_count = ?
       where id = ?`,
  ).run(
    storeParts(db, messageId, parts, 'merge'),
    snapshot.transcript ?? null,
    snapshot.providerId ?? null,
    snapshot.modelId ?? null,
    snapshot.error ?? null,
    snapshot.interrupted ? 1 : 0,
    snapshot.stopped ? 1 : 0,
    snapshot.truncated ? 1 : 0,
    usage?.input ?? null,
    usage?.output ?? null,
    usage?.cacheRead ?? null,
    usage?.cacheWrite ?? null,
    usage?.totalTokens ?? null,
    usage?.context ? JSON.stringify(usage.context) : null,
    usage?.totals ? JSON.stringify(usage.totals) : null,
    snapshot.durationMs ?? null,
    snapshot.responseMs ?? null,
    snapshot.ttftMs ?? null,
    snapshot.createdAt,
    meta.shownLen,
    meta.tocPreview,
    meta.imageCount,
    meta.toolCallCount,
    messageId,
  )
}

const setMessageVariant = (
  db: DatabaseSync,
  messageId: string,
  variantIndex: number,
  variantCount: number,
) =>
  db
    .prepare('update messages set variant_index = ?, variant_count = ? where id = ?')
    .run(variantIndex, variantCount, messageId)

const removeArchivedVariant = (
  db: DatabaseSync,
  sessionId: string,
  promptId: string,
  variantIndex: number,
) =>
  db
    .prepare(
      'delete from reply_variants where session_id = ? and prompt_id = ? and variant_index = ?',
    )
    .run(sessionId, promptId, variantIndex)

/** Drops every archived version of a prompt; the prompt row itself survives an edit. */
export const dropPromptVariants = (db: DatabaseSync, sessionId: string, promptId: string) => {
  db.prepare('delete from reply_variants where session_id = ? and prompt_id = ?').run(
    sessionId,
    promptId,
  )
}

/** Writes one archived snapshot, normalizing the version bounds the same way export/import does. */
export const insertArchivedVariant = (
  db: DatabaseSync,
  input: {
    sessionId: string
    promptId: string
    variantIndex: number
    variantCount: number
    archivedAt: string
    snapshot: ReplySnapshot
  },
) => {
  db.prepare(
    `insert into reply_variants
       (session_id, prompt_id, variant_index, variant_count, archived_at, snapshot,
        provider_id, model_id, used_at, usage_totals)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.sessionId,
    input.promptId,
    Math.max(0, input.variantIndex),
    Math.max(1, input.variantCount),
    input.archivedAt,
    JSON.stringify(input.snapshot),
    input.snapshot.providerId ?? null,
    input.snapshot.modelId ?? null,
    input.snapshot.createdAt ?? null,
    input.snapshot.usage?.totals ? JSON.stringify(input.snapshot.usage.totals) : null,
  )
}

export const restoreArchivedReply = (
  db: DatabaseSync,
  run: { session_id: string; message_id: string },
) => {
  const row = db
    .prepare('select id, seq from messages where id = ? and session_id = ?')
    .get(run.message_id, run.session_id) as { id: string; seq: number } | undefined

  if (!row) {
    return false
  }

  const promptId = promptIdOf(db, run.session_id, row.seq)

  if (!promptId) {
    return false
  }

  const archived = db
    .prepare(
      `select variant_index, snapshot from reply_variants
       where session_id = ? and prompt_id = ? order by archived_at desc limit 1`,
    )
    .get(run.session_id, promptId) as { variant_index: number; snapshot: string } | undefined
  const snapshot = archived ? parseSnapshot(archived.snapshot) : undefined

  if (!archived || !snapshot) {
    return false
  }

  applySnapshot(db, row.id, snapshot)
  setMessageVariant(db, row.id, archived.variant_index, snapshot.variantCount)
  removeArchivedVariant(db, run.session_id, promptId, archived.variant_index)

  return true
}

/** Copies the archived answers of a duplicated conversation onto its new prompt ids. */
export const copyPromptVariants = (
  db: DatabaseSync,
  sourceId: string,
  targetId: string,
  promptIds: ReadonlyMap<string, string>,
) => {
  const variants = db
    .prepare(
      `select prompt_id, variant_index, variant_count, archived_at, snapshot,
              provider_id, model_id, used_at, usage_totals
         from reply_variants where session_id = ?`,
    )
    .all(sourceId) as {
    prompt_id: string
    variant_index: number
    variant_count: number
    archived_at: string
    snapshot: string
    provider_id: string | null
    model_id: string | null
    used_at: string | null
    usage_totals: string | null
  }[]
  const insert = db.prepare(
    `insert into reply_variants
       (session_id, prompt_id, variant_index, variant_count, archived_at, snapshot,
        provider_id, model_id, used_at, usage_totals)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )

  for (const variant of variants) {
    const promptId = promptIds.get(variant.prompt_id)

    if (promptId) {
      insert.run(
        targetId,
        promptId,
        variant.variant_index,
        variant.variant_count,
        variant.archived_at,
        variant.snapshot,
        variant.provider_id,
        variant.model_id,
        variant.used_at,
        variant.usage_totals,
      )
    }
  }
}

/** The row stays the same, so a run started afterwards still writes into it. */
export const switchReplyVariant = (input: {
  sessionId: string
  messageId: string
  direction: -1 | 1
}) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)

    const row = db
      .prepare('select * from messages where id = ? and session_id = ?')
      .get(input.messageId, sessionId) as MessageRow | undefined

    if (!row || row.role !== 'assistant') {
      throw new AppError('chat.regenerateMissingReply')
    }

    const promptId = promptIdOf(db, sessionId, row.seq)

    if (!promptId) {
      return
    }

    const count = row.variant_count
    let index = row.variant_index + input.direction
    let snapshot: ReplySnapshot | undefined

    while (index >= 0 && index < count) {
      const archived = db
        .prepare(
          `select snapshot from reply_variants
           where session_id = ? and prompt_id = ? and variant_index = ?`,
        )
        .get(sessionId, promptId, index) as { snapshot: string } | undefined

      snapshot = archived ? parseSnapshot(archived.snapshot) : undefined

      if (snapshot) {
        break
      }

      index += input.direction
    }

    if (!snapshot) {
      return
    }

    archiveReply(db, sessionId, promptId, row)
    applySnapshot(db, row.id, snapshot)
    setMessageVariant(db, row.id, index, count)
    removeArchivedVariant(db, sessionId, promptId, index)

    // An answer inside the summarized prefix was written into the summary as it stood then
    dropCompactionCovering(db, sessionId, row.seq)

    db.prepare('update sessions set updated_at = ? where id = ?').run(
      new Date().toISOString(),
      sessionId,
    )
  })
