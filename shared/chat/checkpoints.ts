import { randomUUID } from 'node:crypto'
import { chatDatabase, transaction } from './chat-db.js'

/**
 * The history a rollback needs: what the files looked like just before a turn ran. One checkpoint
 * per turn that changed something, keyed by the prompt's seq so the same cut that removes messages
 * removes the snapshots standing behind them.
 *
 * The content itself lives beside the database, addressed by hash; this module only keeps the index
 * and lets the triggers in chat-db.ts count the references.
 */

export type CheckpointFile = {
  path: string
  /** The content before the turn, or null when the file did not exist then. */
  beforeHash: string | null
  existed: boolean
  /** The content the turn left behind, or null when it could not be read back. */
  afterHash: string | null
}

/** One file as a rollback sees it: the earliest checkpoint that mentions the path wins. */
export type CheckpointEntry = CheckpointFile & {
  seq: number
  createdAt: string
}

export type CheckpointInput = {
  sessionId: string
  /** The prompt this turn belongs to; a regenerated turn adds another row for the same one. */
  messageId: string
  seq: number
  files: readonly CheckpointFile[]
}

/** A blob row must exist before the files reference it: the insert trigger only raises `refs`. */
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

    db.prepare(
      'insert into checkpoints (id, session_id, message_id, seq, created_at) values (?, ?, ?, ?, ?)',
    ).run(id, input.sessionId, input.messageId, input.seq, new Date().toISOString())

    const file = db.prepare(
      `insert into checkpoint_files (checkpoint_id, path, before_hash, existed, after_hash)
       values (?, ?, ?, ?, ?)`,
    )

    for (const entry of input.files) {
      file.run(id, entry.path, entry.beforeHash, entry.existed ? 1 : 0, entry.afterHash)
    }
  })

/**
 * Every file a rollback to `seq` has to handle, oldest checkpoint first. A path touched by several
 * turns appears once per turn, which is what lets the caller keep the earliest `before`.
 */
export const checkpointsFrom = (sessionId: string, seq: number): CheckpointEntry[] => {
  const rows = chatDatabase()
    .prepare(
      `select f.path, f.before_hash as beforeHash, f.existed, f.after_hash as afterHash,
              c.seq, c.created_at as createdAt
         from checkpoints c
         join checkpoint_files f on f.checkpoint_id = c.id
        where c.session_id = ? and c.seq >= ?
        order by c.seq asc, c.created_at asc`,
    )
    .all(sessionId, seq) as {
    path: string
    beforeHash: string | null
    existed: number
    afterHash: string | null
    seq: number
    createdAt: string
  }[]

  return rows.map((row) => ({
    path: row.path,
    beforeHash: row.beforeHash,
    existed: row.existed === 1,
    afterHash: row.afterHash,
    seq: row.seq,
    createdAt: row.createdAt,
  }))
}

/** Drops the snapshots of a cut: the prompt at `seq` no longer exists, so neither do its files. */
export const dropCheckpointsFrom = (sessionId: string, seq: number) => {
  chatDatabase()
    .prepare('delete from checkpoints where session_id = ? and seq >= ?')
    .run(sessionId, seq)
}

/** The rolling window: a conversation keeps its most recent `keep` checkpoints, not every one. */
export const pruneSessionCheckpoints = (sessionId: string, keep: number) => {
  chatDatabase()
    .prepare(
      `delete from checkpoints where id in (
         select id from checkpoints where session_id = ?
          order by created_at desc, rowid desc limit -1 offset ?)`,
    )
    .run(sessionId, keep)
}

/** Retention sweep: a checkpoint older than the window is not worth its disk. */
export const expireCheckpoints = (before: string) => {
  chatDatabase().prepare('delete from checkpoints where created_at < ?').run(before)
}

export const dropSessionCheckpoints = (sessionId: string) => {
  chatDatabase().prepare('delete from checkpoints where session_id = ?').run(sessionId)
}

/**
 * Takes the blobs nothing references any more and returns them, so the caller can unlink the files.
 * Rows with `refs = 0` are normal: a crash between writing a blob and its checkpoint leaves one.
 */
export const releaseStaleBlobs = (): { hash: string; size: number }[] =>
  transaction(() => {
    const db = chatDatabase()
    const rows = db.prepare('select hash, size from snapshot_blobs where refs <= 0').all() as {
      hash: string
      size: number
    }[]

    if (rows.length) {
      db.prepare('delete from snapshot_blobs where refs <= 0').run()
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
