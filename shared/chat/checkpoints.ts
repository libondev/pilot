import type { ConnectionId } from '../workspace/connections.js'
import { randomUUID } from 'node:crypto'
import { chatDatabase, transaction } from './chat-db.js'

/**
 * What the files looked like just before a turn ran, keyed by the prompt's seq so the cut that removes
 * messages removes the snapshots behind them.
 *
 * The content lives beside the database, addressed by hash; the triggers in chat-db.ts count references.
 */

export type CheckpointFile = {
  connectionId: ConnectionId
  path: string
  /** POSIX permission bits of the file before the turn, when it existed. */
  mode: number | null
  /** The content before the turn, or null when the file did not exist then. */
  beforeHash: string | null
  /** The content the turn left behind, or null when it could not be read back. */
  afterHash: string | null
}

/** A rollback takes the earliest checkpoint that mentions a path. */
export type CheckpointEntry = CheckpointFile & {
  seq: number
  createdAt: string
}

type CheckpointInput = {
  sessionId: string
  seq: number
  files: readonly CheckpointFile[]
}

/** The insert trigger only raises `refs`, so the blob row has to exist first. */
export const retainBlob = (hash: string, size: number) => {
  chatDatabase()
    .prepare(
      'insert or ignore into snapshot_blobs (hash, size, refs, created_at) values (?, ?, 0, ?)',
    )
    .run(hash, size, new Date().toISOString())
}

export const insertCheckpoint = (input: CheckpointInput) =>
  transaction(() => {
    const db = chatDatabase()
    const id = randomUUID()

    db.prepare('insert into checkpoints (id, session_id, seq, created_at) values (?, ?, ?, ?)').run(
      id,
      input.sessionId,
      input.seq,
      new Date().toISOString(),
    )

    const file = db.prepare(
      `insert into checkpoint_files (checkpoint_id, connection_id, path, mode, before_hash, after_hash)
       values (?, ?, ?, ?, ?, ?)`,
    )

    for (const entry of input.files) {
      file.run(id, entry.connectionId, entry.path, entry.mode, entry.beforeHash, entry.afterHash)
    }
  })

/**
 * Oldest first. A path touched by several turns appears once per turn, which lets the caller keep the
 * earliest `before`.
 */
export const checkpointsFrom = (sessionId: string, seq: number): CheckpointEntry[] => {
  const rows = chatDatabase()
    .prepare(
      `select f.connection_id as connectionId, f.path, f.mode,
              f.before_hash as beforeHash, f.after_hash as afterHash,
              c.seq, c.created_at as createdAt
         from checkpoints c
         join checkpoint_files f on f.checkpoint_id = c.id
        where c.session_id = ? and c.seq >= ?
        order by c.seq asc, c.created_at asc`,
    )
    .all(sessionId, seq) as {
    connectionId: ConnectionId
    path: string
    mode: number | null
    beforeHash: string | null
    afterHash: string | null
    seq: number
    createdAt: string
  }[]

  return rows.map((row) => ({
    connectionId: row.connectionId,
    path: row.path,
    mode: row.mode,
    beforeHash: row.beforeHash,
    afterHash: row.afterHash,
    seq: row.seq,
    createdAt: row.createdAt,
  }))
}

/** Parent checkpoints from `seq` plus any child subagent checkpoints created at/after `promptCreatedAt`. */
export const checkpointsForRollback = (
  sessionId: string,
  seq: number,
  promptCreatedAt: string,
): CheckpointEntry[] => {
  const rows = chatDatabase()
    .prepare(
      `select f.connection_id as connectionId, f.path, f.mode,
              f.before_hash as beforeHash, f.after_hash as afterHash,
              c.seq, c.created_at as createdAt
         from checkpoints c
         join checkpoint_files f on f.checkpoint_id = c.id
        where (c.session_id = ? and c.seq >= ?)
           or (c.session_id in (select id from sessions where parent_session_id = ?)
               and c.created_at >= ?)
        order by c.created_at asc, c.rowid asc`,
    )
    .all(sessionId, seq, sessionId, promptCreatedAt) as {
    connectionId: ConnectionId
    path: string
    mode: number | null
    beforeHash: string | null
    afterHash: string | null
    seq: number
    createdAt: string
  }[]

  return rows.map((row) => ({
    connectionId: row.connectionId,
    path: row.path,
    mode: row.mode,
    beforeHash: row.beforeHash,
    afterHash: row.afterHash,
    seq: row.seq,
    createdAt: row.createdAt,
  }))
}

/** Removes checkpoints belonging to child subagent sessions created at/after `sinceCreatedAt`. */
export const dropChildCheckpointsSince = (parentSessionId: string, sinceCreatedAt: string) => {
  chatDatabase()
    .prepare(
      `delete from checkpoints
        where session_id in (select id from sessions where parent_session_id = ?)
          and created_at >= ?`,
    )
    .run(parentSessionId, sinceCreatedAt)
}

/** The prompt at `seq` no longer exists, so neither do its snapshots. */
export const dropCheckpointsFrom = (sessionId: string, seq: number) => {
  chatDatabase()
    .prepare('delete from checkpoints where session_id = ? and seq >= ?')
    .run(sessionId, seq)
}

export const pruneSessionCheckpoints = (sessionId: string, keep: number) => {
  chatDatabase()
    .prepare(
      `delete from checkpoints where id in (
         select id from checkpoints where session_id = ?
          order by created_at desc, rowid desc limit -1 offset ?)`,
    )
    .run(sessionId, keep)
}

export const expireCheckpoints = (before: string) => {
  chatDatabase().prepare('delete from checkpoints where created_at < ?').run(before)
}

export const dropSessionCheckpoints = (sessionId: string) => {
  chatDatabase().prepare('delete from checkpoints where session_id = ?').run(sessionId)
}

/**
 * Returns the blobs nothing references any more so the caller can unlink the files. `refs = 0` is
 * normal: a crash between writing a blob and its checkpoint leaves one.
 */
export const releaseStaleBlobs = (keepHashes?: {
  has: (hash: string) => boolean
}): { hash: string; size: number }[] =>
  transaction(() => {
    const db = chatDatabase()
    const rows = (
      db.prepare('select hash, size from snapshot_blobs where refs <= 0').all() as {
        hash: string
        size: number
      }[]
    ).filter((row) => !keepHashes?.has(row.hash))

    if (rows.length) {
      const del = db.prepare('delete from snapshot_blobs where hash = ? and refs <= 0')

      for (const row of rows) {
        del.run(row.hash)
      }
    }

    return rows
  })

/** Bytes each conversation holds, oldest first: what the total-size cap evicts from. */
export const sessionSnapshots = (): { sessionId: string; bytes: number; oldest: string }[] =>
  chatDatabase()
    .prepare(
      `select used.session_id as sessionId, sum(b.size) as bytes, min(used.created_at) as oldest
         from (select distinct c.session_id, c.created_at, f.before_hash
                 from checkpoints c join checkpoint_files f on f.checkpoint_id = c.id
                where f.before_hash is not null) used
         join snapshot_blobs b on b.hash = used.before_hash
        group by used.session_id
        order by oldest asc`,
    )
    .all() as { sessionId: string; bytes: number; oldest: string }[]

export const totalSnapshotBytes = (): number => {
  const row = chatDatabase()
    .prepare('select coalesce(sum(size), 0) as bytes from snapshot_blobs')
    .get() as { bytes: number }

  return row.bytes
}
