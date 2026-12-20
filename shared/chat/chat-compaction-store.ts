import type { ChatContextCompaction } from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { chatDatabase } from './chat-db.js'
import { assertSessionId } from './chat-ids.js'
import { parseCompactionSegments } from './chat.js'

export type CompactionColumns = {
  context_summary: string | null
  context_compacted_seq: number | null
  context_compacted_at: string | null
  context_estimated_tokens: number | null
}

/** Complete or absent: a half-written value reads as no compaction, so the full history replays. */
export const compactionOf = (row: CompactionColumns): ChatContextCompaction | undefined => {
  const estimated = row.context_estimated_tokens
  const segments = parseCompactionSegments(row.context_summary)

  if (
    !segments ||
    row.context_compacted_seq === null ||
    !row.context_compacted_at ||
    estimated === null
  ) {
    return undefined
  }

  return {
    segments,
    compactedSeq: row.context_compacted_seq,
    compactedAt: row.context_compacted_at,
    estimatedTokens: estimated,
  }
}

/** Forward-only, so two callers that read the old point cannot leave the newer summary with the older seq. */
export const updateSessionCompaction = (id: string, compaction: ChatContextCompaction): boolean => {
  const result = chatDatabase()
    .prepare(
      `update sessions
          set context_summary = ?, context_compacted_seq = ?, context_compacted_at = ?,
              context_estimated_tokens = ?
        where id = ? and (context_compacted_seq is null or context_compacted_seq < ?)`,
    )
    .run(
      JSON.stringify(compaction.segments),
      compaction.compactedSeq,
      compaction.compactedAt,
      compaction.estimatedTokens,
      assertSessionId(id),
      compaction.compactedSeq,
    )

  return Number(result.changes) > 0
}

/**
 * The last seq the replay replaces; 0 prunes nothing. Stored rather than recomputed: moving it would
 * change bytes mid-prefix and end the provider's cache.
 */
export const readSessionPruneBefore = (id: string): number => {
  const row = chatDatabase()
    .prepare('select prune_before_seq from sessions where id = ?')
    .get(assertSessionId(id)) as { prune_before_seq: number | null } | undefined

  return row?.prune_before_seq ?? 0
}

/** Forward only: a smaller boundary would un-prune bytes. */
export const updateSessionPruneBefore = (id: string, seq: number) => {
  chatDatabase()
    .prepare(
      `update sessions set prune_before_seq = ?
        where id = ? and (prune_before_seq is null or prune_before_seq < ?)`,
    )
    .run(seq, assertSessionId(id), seq)
}

const clearCompactionSummary = (
  db: DatabaseSync,
  sessionId: string,
  filter: string,
  params: readonly (string | number)[],
) =>
  db
    .prepare(
      `update sessions set context_summary = null, context_compacted_seq = null,
        context_compacted_at = null, context_estimated_tokens = null
      where id = ? and context_compacted_seq is not null and ${filter}`,
    )
    .run(sessionId, ...params)

/** Drops a summary covering messages the cut removed: the model would read a summary of what it cannot see. */
export const dropStaleCompaction = (db: DatabaseSync, sessionId: string) =>
  clearCompactionSummary(
    db,
    sessionId,
    'context_compacted_seq > (select coalesce(max(seq), 0) from messages where session_id = ?)',
    [sessionId],
  )

/**
 * Drops a summary that ends at or above `seq`, whose text is no longer what the row holds; one ending
 * above the message describes a prefix the change never touched.
 */
export const dropCompactionCovering = (db: DatabaseSync, sessionId: string, seq: number) =>
  clearCompactionSummary(db, sessionId, 'context_compacted_seq >= ?', [seq])

/** Keeps the prune boundary inside what a cut left behind. */
export const clampPruneBefore = (db: DatabaseSync, sessionId: string, seq: number) => {
  const boundary = Math.max(0, seq)

  db.prepare(
    `update sessions set prune_before_seq = ?
      where id = ? and prune_before_seq is not null and prune_before_seq > ?`,
  ).run(boundary, sessionId, boundary)
}
