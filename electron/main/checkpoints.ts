import type { ChatFileChange } from '../../shared/chat/chat.js'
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
import { messageOf } from '../../shared/core/guards.js'
import { dataDir } from '../../shared/storage/json-file.js'
import { headBefore } from './git-diff.js'
import { logError } from './log.js'

/**
 * File snapshots behind `/rewind`: what a turn is about to change, kept until the conversation is
 * cut or the window expires.
 *
 * Only the model's own file tools are captured — `write` and `edit` name their target, so the file
 * is known before it is touched. `bash` is deliberately out of scope: a shell can modify anything,
 * so nothing it does is tracked, and the rollback dialog says as much.
 *
 * The same buffer answers the reply's summary of the turn; `touched` keeps every path the tools named,
 * so a file too large to snapshot is still listed there even though it cannot be compared or restored.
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
  seq: number
  files: Map<string, CheckpointFile>
  /** Every path a file tool named this turn, with whether it existed then; `files` is the subset
   * whose content could be captured. */
  touched: Map<string, { existed: boolean }>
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

/** Whether something is still a file, without reading a byte of it. */
const stillThere = (path: string) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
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
      `select seq from messages where session_id = ? and role = 'user'
        order by seq desc limit 1`,
    )
    .get(sessionId) as { seq: number } | undefined

  return row ? { sessionId, seq: row.seq, files: new Map(), touched: new Map() } : null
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

  // The first touch decides what the file looked like before the turn; a later one would read it
  // back mid-turn
  if (turn.touched.has(path)) {
    return
  }

  const content = readIfFile(path)

  turn.touched.set(path, { existed: content !== undefined })

  if (!content) {
    // A `write` that creates the file: the rollback deletes it again
    turn.files.set(path, { path, beforeHash: null, afterHash: null })

    return
  }

  if (content.byteLength > maxBlobBytes) {
    return
  }

  turn.files.set(path, {
    path,
    beforeHash: storeBlob(content),
    afterHash: null,
  })
}

/** The text a snapshot holds, or undefined when the blob is gone or unreadable. */
const textOf = (content: Buffer | undefined) => content?.toString('utf8')

/** The lines of a text, with a final newline not read as an empty line of its own. */
const linesOf = (text: string) => {
  if (!text) {
    return []
  }

  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
}

/**
 * How many lines a change wrote and dropped, without a diff library: the lines the two versions share
 * at the start and at the end are not part of the change, and both leftovers are.
 */
const lineStats = (before: string, after: string) => {
  const from = linesOf(before)
  const to = linesOf(after)
  let start = 0

  while (start < from.length && start < to.length && from[start] === to[start]) {
    start += 1
  }

  let fromEnd = from.length - 1
  let toEnd = to.length - 1

  while (fromEnd >= start && toEnd >= start && from[fromEnd] === to[toEnd]) {
    fromEnd -= 1
    toEnd -= 1
  }

  return { added: toEnd - start + 1, removed: fromEnd - start + 1 }
}

/** One entry per path this turn touched, with what can be said about it from the snapshot. */
const changesOf = (turn: Turn, files: readonly CheckpointFile[]): ChatFileChange[] => {
  const captured = new Map(files.map((file) => [file.path, file]))
  const changes: ChatFileChange[] = []

  for (const [path, seen] of turn.touched) {
    const file = captured.get(path)

    // Named by a tool but not captured: too large to compare, so the path is all the list can say
    if (!file) {
      // A write that never produced a file over one that did not exist is not a change
      if (!seen.existed && !stillThere(path)) {
        continue
      }

      changes.push({ path, status: seen.existed ? 'modified' : 'created' })

      continue
    }

    const beforeHash = file.beforeHash
    const after = readIfFile(path)

    // A write that left no file behind, over one that never existed, is not a change
    if (beforeHash === null && !after) {
      continue
    }

    // Edited back to what it was: the turn left nothing behind to report
    if (beforeHash !== null && beforeHash === file.afterHash) {
      continue
    }

    if (!after) {
      const before = beforeHash ? textOf(readBlob(beforeHash)) : undefined

      changes.push({
        path,
        status: 'deleted',
        ...(before === undefined ? {} : { added: 0, removed: linesOf(before).length }),
      })

      continue
    }

    if (beforeHash === null) {
      changes.push({
        path,
        // A file that existed but could not be read has no before to compare against
        status: seen.existed ? 'modified' : 'created',
        ...(seen.existed ? {} : { added: linesOf(after.toString('utf8')).length, removed: 0 }),
      })

      continue
    }

    const before = textOf(readBlob(beforeHash))

    changes.push({
      path,
      status: 'modified',
      ...(before === undefined ? {} : lineStats(before, after.toString('utf8'))),
    })
  }

  return changes
}

/**
 * Closes the turn: each captured file is read back to remember what the turn left behind, and the
 * whole set is stored as one checkpoint. A turn that changed nothing stores nothing.
 *
 * The summary comes from the same read, so the reply lists what the checkpoint could restore instead
 * of what the tools claimed.
 */
export const commitTurn = (turn: Turn | null, keep: number): ChatFileChange[] => {
  if (!turn) {
    return []
  }

  const files = [...turn.files.values()].map((file) => ({
    ...file,
    afterHash: contentHashOf(file.path),
  }))
  const changes = changesOf(turn, files)

  if (files.length > 0) {
    insertCheckpoint({
      sessionId: turn.sessionId,
      seq: turn.seq,
      files,
    })
    pruneSessionCheckpoints(turn.sessionId, keep)
  }

  turn.files.clear()
  turn.touched.clear()

  return changes
}

/**
 * The file as the turn that answered prompt `seq` found it, and whether something has changed it
 * again since. Null when retention has already dropped that turn: a diff without its "before" would
 * be a fiction, so the panel says the snapshot is gone instead.
 *
 * `base` picks where that "before" comes from: a checkpoint, or HEAD for a file git saw change while
 * it was clean, which is exactly what the turn started from.
 */
export const turnBefore = async (sessionId: string, seq: number, path: string, base?: 'head') => {
  if (base === 'head') {
    return headBefore(path)
  }

  const row = chatDatabase()
    .prepare(
      `select f.before_hash as beforeHash, f.after_hash as afterHash
         from checkpoints c
         join checkpoint_files f on f.checkpoint_id = c.id
        where c.session_id = ? and c.seq = ? and f.path = ?
        order by c.created_at asc, c.rowid asc
        limit 1`,
    )
    .get(sessionId, seq, path) as
    | { beforeHash: string | null; afterHash: string | null }
    | undefined

  if (!row) {
    return null
  }

  const before = row.beforeHash ? textOf(readBlob(row.beforeHash)) : null

  // The index survives the blob it points at for a moment; an empty "before" would read as a new file
  if (row.beforeHash && before === undefined) {
    return null
  }

  return {
    // A null before is a file the turn created: the diff starts from nothing
    before: before ?? null,
    changedLater: contentHashOf(path) !== row.afterHash,
  }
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
      // A null `before` is the file the turn created, so the rollback deletes it again
      action: entry.beforeHash ? 'restore' : 'delete',
      beforeHash: entry.beforeHash,
      // A file already sitting at `before` needs no warning: either it was never touched after the
      // turn, or the user rewound it by hand (or with "files only") and this would be a no-op
      conflict:
        entry.beforeHash !== null &&
        left !== null &&
        current !== left &&
        current !== entry.beforeHash,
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
        failed.push({ path: file.path, reason: messageOf(error) })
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
      failed.push({ path: file.path, reason: messageOf(error) })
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
