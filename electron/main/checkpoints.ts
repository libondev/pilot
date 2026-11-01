import type { CheckpointFile, CheckpointEntry } from '../../shared/chat/checkpoints.js'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { chatDatabase } from '../../shared/chat/chat-db.js'
import {
  dropSessionCheckpoints,
  expireCheckpoints,
  insertCheckpoint,
  checkpointsFrom,
  pruneSessionCheckpoints,
  releaseStaleBlobs,
  retainBlob,
  sessionSnapshots,
  totalSnapshotBytes,
} from '../../shared/chat/checkpoints.js'
import { dataDir } from '../../shared/storage/json-file.js'
import { logError } from './log.js'

/**
 * File snapshots behind `/rewind`: what a turn is about to change, kept until the conversation is
 * cut or the window expires.
 *
 * Only the model's own file tools are captured — `write` and `edit` name their target, so the file
 * is known before it is touched. `bash` is deliberately out of scope: a shell can modify anything,
 * so nothing it does is tracked, and the rollback dialog says as much.
 *
 * Blobs are content addressed on disk instead of in SQLite: a snapshot is a file copy, the database
 * only keeps the index, and dropping a row actually returns the disk.
 */

/** A file larger than this is not captured: one snapshot must not cost a conversation's budget. */
const maxBlobBytes = 256 * 1024

/** Checkpoints a conversation keeps, newest first; an older turn is only reachable by Git. */
export const checkpointWindow = 100

/** Retention of a snapshot nobody rewinds to, in days. */
export const checkpointRetentionDays = 30

/** Total snapshot bytes across the app; the oldest conversations are evicted above it. */
export const checkpointMaxBytes = 2 * 1024 ** 3

/** Concurrent turns on one conversation do not exist, so every turn owns its own capture buffer. */
export type Turn = {
  sessionId: string
  messageId: string
  seq: number
  files: Map<string, CheckpointFile>
}

export type RollbackFilePlan = {
  path: string
  action: 'restore' | 'delete'
  /** The blob to write back; null when the file did not exist before the turn. */
  beforeHash: string | null
  /** The file changed after the turn that snapshotted it: restoring would drop that work too. */
  conflict: boolean
}

export type RollbackPlan = {
  messageId: string
  seq: number
  messages: number
  files: RollbackFilePlan[]
}

export type RollbackResult = {
  restored: number
  deleted: number
  failed: { path: string; reason: string }[]
}

const snapshotsDir = () => join(dataDir(), 'snapshots')

const stringOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const blobPath = (hash: string) => join(snapshotsDir(), hash.slice(0, 2), hash)

const hashOf = (content: Buffer) => createHash('sha256').update(content).digest('hex')

/** Reads a file without following anything surprising: a directory or a vanished path counts as none. */
const readIfFile = (path: string): Buffer | undefined => {
  try {
    if (!statSync(path).isFile()) {
      return undefined
    }

    return readFileSync(path)
  } catch {
    return undefined
  }
}

const contentHashOf = (path: string): string | null => {
  const content = readIfFile(path)

  return content ? hashOf(content) : null
}

const storeBlob = (content: Buffer) => {
  const hash = hashOf(content)
  const target = blobPath(hash)

  try {
    statSync(target)
  } catch {
    mkdirSync(dirname(target), { recursive: true })
    const pending = `${target}.${process.pid}.tmp`
    writeFileSync(pending, content)
    renameSync(pending, target)
  }

  retainBlob(hash, content.byteLength)

  return hash
}

/** The prompt this turn answers: the newest user message, which the run already wrote. */
export const openTurn = (sessionId: string): Turn | null => {
  const row = chatDatabase()
    .prepare(
      `select id, seq from messages where session_id = ? and role = 'user'
        order by seq desc limit 1`,
    )
    .get(sessionId) as { id: string; seq: number } | undefined

  return row ? { sessionId, messageId: row.id, seq: row.seq, files: new Map() } : null
}

/**
 * Called before a tool runs. Only `write` and `edit` are captured, and only the first time a path
 * is touched this turn: the earliest content is the state a rollback has to restore.
 */
export const captureBefore = (
  turn: Turn | null,
  tool: string,
  args: unknown,
  resolvePath: (path: string) => { path: string },
) => {
  if (!turn || (tool !== 'write' && tool !== 'edit')) {
    return
  }

  try {
    rememberBefore(turn, args, resolvePath)
  } catch (error) {
    // A snapshot is a convenience: losing one must never be the reason an edit does not run
    logError('chat', 'failed to capture a file for /rewind', error)
  }
}

const rememberBefore = (
  turn: Turn,
  args: unknown,
  resolvePath: (path: string) => { path: string },
) => {
  const raw = args as { path?: unknown }

  if (typeof raw.path !== 'string' || !raw.path.trim()) {
    return
  }

  const path = resolvePath(raw.path).path

  if (turn.files.has(path)) {
    return
  }

  const content = readIfFile(path)

  if (!content) {
    // A `write` that creates the file: the rollback deletes it again
    turn.files.set(path, { path, beforeHash: null, existed: false, afterHash: null })

    return
  }

  if (content.byteLength > maxBlobBytes) {
    return
  }

  turn.files.set(path, {
    path,
    beforeHash: storeBlob(content),
    existed: true,
    afterHash: null,
  })
}

/**
 * Closes the turn: each captured file is read back to remember what the turn left behind, and the
 * whole set is stored as one checkpoint. A turn that changed nothing stores nothing.
 */
export const commitTurn = (turn: Turn | null, keep: number) => {
  if (!turn || turn.files.size === 0) {
    return
  }

  const files = [...turn.files.values()].map((file) => ({
    ...file,
    afterHash: contentHashOf(file.path),
  }))

  insertCheckpoint({
    sessionId: turn.sessionId,
    messageId: turn.messageId,
    seq: turn.seq,
    files,
  })
  pruneSessionCheckpoints(turn.sessionId, keep)
  turn.files.clear()
}

/** The earliest `before` per path, plus what the last turn that touched it left there. */
const planOf = (entries: readonly CheckpointEntry[]): RollbackFilePlan[] => {
  const earliest = new Map<string, CheckpointEntry>()
  const latest = new Map<string, CheckpointEntry>()

  for (const entry of entries) {
    if (!earliest.has(entry.path)) {
      earliest.set(entry.path, entry)
    }

    latest.set(entry.path, entry)
  }

  return [...earliest.values()].map((entry) => {
    const current = contentHashOf(entry.path)
    const left = latest.get(entry.path)?.afterHash ?? null

    return {
      path: entry.path,
      action: entry.existed ? 'restore' : 'delete',
      beforeHash: entry.beforeHash,
      // A file already sitting at `before` needs no warning: either it was never touched after the
      // turn, or the user rewound it by hand (or with "files only") and this would be a no-op
      conflict: entry.existed && left !== null && current !== left && current !== entry.beforeHash,
    }
  })
}

/** What a rollback would do, without touching anything: the dialog shows these numbers. */
export const planRollback = (sessionId: string, messageId: string): RollbackPlan | null => {
  const db = chatDatabase()
  const row = db
    .prepare('select seq, role from messages where id = ? and session_id = ?')
    .get(messageId, sessionId) as { seq: number; role: string } | undefined

  if (!row || row.role !== 'user') {
    return null
  }

  const messages = db
    .prepare('select count(*) as count from messages where session_id = ? and seq >= ?')
    .get(sessionId, row.seq) as { count: number }

  return {
    messageId,
    seq: row.seq,
    messages: messages.count,
    files: planOf(checkpointsFrom(sessionId, row.seq)),
  }
}

const writeBytes = (path: string, content: Buffer) => {
  mkdirSync(dirname(path), { recursive: true })
  const pending = `${path}.${process.pid}.tmp`
  writeFileSync(pending, content)
  renameSync(pending, path)
}

/**
 * Restores the plan and reports what it could not do. Files are restored first: a message cut that
 * succeeded while a file failed would leave the conversation claiming work that is still on disk.
 */
export const applyRollback = (plan: RollbackPlan): RollbackResult => {
  let restored = 0
  let deleted = 0
  const failed: { path: string; reason: string }[] = []

  for (const file of plan.files) {
    if (file.action === 'delete') {
      try {
        rmSync(file.path, { force: true })
        deleted += 1
      } catch (error) {
        failed.push({ path: file.path, reason: stringOf(error) })
      }

      continue
    }

    const content = file.beforeHash ? readBlob(file.beforeHash) : undefined

    if (!content) {
      failed.push({ path: file.path, reason: 'the snapshot is gone' })

      continue
    }

    try {
      writeBytes(file.path, content)
      restored += 1
    } catch (error) {
      failed.push({ path: file.path, reason: stringOf(error) })
    }
  }

  return { restored, deleted, failed }
}

/** Drops the blobs nothing references any more, so the disk follows the index at once. */
export const collectSnapshots = () => {
  for (const blob of releaseStaleBlobs()) {
    rmSync(blobPath(blob.hash), { force: true })
  }
}

/** Retention: the window in days, plus the total-size cap that evicts the oldest conversations. */
export const sweepSnapshots = () => {
  const cutoff = new Date(Date.now() - checkpointRetentionDays * 24 * 60 * 60 * 1000).toISOString()

  expireCheckpoints(cutoff)

  for (const session of sessionSnapshots()) {
    if (totalSnapshotBytes() <= checkpointMaxBytes) {
      break
    }

    dropSessionCheckpoints(session.sessionId)
  }

  collectSnapshots()
}

export const readBlob = (hash: string) => readIfFile(blobPath(hash))
