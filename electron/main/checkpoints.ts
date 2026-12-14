import type { ChatFileChange } from '../../shared/chat/chat.js'
import type { CheckpointFile, CheckpointEntry } from '../../shared/chat/checkpoints.js'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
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
import { AppError } from '../../shared/core/app-error.js'
import { messageOf } from '../../shared/core/guards.js'
import { dataDir } from '../../shared/storage/json-file.js'
import { logError } from './log.js'

/**
 * File snapshots behind `/rewind`: what a turn is about to change, kept until the conversation is cut
 * or the window expires. Only `write` and `edit` are captured, because they name their target; `bash`
 * is out of scope, since a shell can modify anything. `touched` keeps every path the tools named, so a
 * file too large to snapshot is still listed though it cannot be restored. Blobs are content addressed
 * on disk, so dropping a row returns the disk.
 */

/** A file larger than this is not captured: one snapshot must not cost a conversation's budget. */
const maxBlobBytes = 256 * 1024

/** Checkpoints a conversation keeps, newest first; an older turn is only reachable by Git. */
export const checkpointWindow = 100

/** Retention of a snapshot nobody rewinds to, in days. */
const checkpointRetentionDays = 30

/** Total snapshot bytes across the app; the oldest conversations are evicted above it. */
const checkpointMaxBytes = 2 * 1024 ** 3

/** Concurrent turns on one conversation do not exist, so every turn owns its own buffer. */
type Turn = {
  sessionId: string
  seq: number
  files: Map<string, CheckpointFile>
  /** Every path a file tool named this turn, with whether it existed then; `files` is the subset
   * whose content could be captured. */
  touched: Map<string, { existed: boolean }>
}

type RollbackFilePlan = {
  path: string
  action: 'restore' | 'delete'
  /** The blob to write back; null when the file did not exist before the turn. */
  beforeHash: string | null
  /** The file changed after the turn that snapshotted it: restoring would drop that work too. */
  conflict: boolean
}

type RollbackPlan = {
  messageId: string
  seq: number
  messages: number
  confirmation?: string
  files: RollbackFilePlan[]
}

type RollbackResult = {
  restored: number
  deleted: number
  failed: { path: string; reason: string }[]
}

const snapshotsDir = () => join(dataDir(), 'snapshots')

const blobPath = (hash: string) => join(snapshotsDir(), hash.slice(0, 2), hash)

const hashOf = (content: Buffer) => createHash('sha256').update(content).digest('hex')

/** Blobs pinned by in-flight turns so cross-session GC never unlinks them before commitTurn. */
const pinnedBlobs = new Map<string, number>()

const pinBlob = (hash: string) => {
  pinnedBlobs.set(hash, (pinnedBlobs.get(hash) ?? 0) + 1)
}

const unpinTurn = (turn: Turn) => {
  for (const file of turn.files.values()) {
    if (!file.beforeHash) {
      continue
    }

    const next = (pinnedBlobs.get(file.beforeHash) ?? 0) - 1

    if (next > 0) {
      pinnedBlobs.set(file.beforeHash, next)
    } else {
      pinnedBlobs.delete(file.beforeHash)
    }
  }
}

const readIfFile = (path: string, maxBytes?: number): { existed: boolean; content?: Buffer } => {
  try {
    const info = statSync(path)

    if (!info.isFile()) {
      return { existed: false }
    }

    if (maxBytes !== undefined && info.size > maxBytes) {
      return { existed: true }
    }

    return { existed: true, content: readFileSync(path) }
  } catch {
    return { existed: false }
  }
}

const contentHashOf = (path: string): string | null => {
  const { content } = readIfFile(path)

  return content ? hashOf(content) : null
}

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

/** The newest user message, which the run already wrote before the turn. */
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
 * Called before a tool runs; only the first touch of a path this turn, since the earliest content is
 * what a rollback has to restore.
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

  // The first touch decides the before state; a later one would read the file back mid-turn
  if (turn.touched.has(path)) {
    return
  }

  // Check stat.size before reading so large files never load into RAM just to be skipped.
  const { existed, content } = readIfFile(path, maxBlobBytes)

  turn.touched.set(path, { existed })

  if (!existed) {
    turn.files.set(path, { path, beforeHash: null, afterHash: null })

    return
  }

  if (!content) {
    return
  }

  const beforeHash = storeBlob(content)
  pinBlob(beforeHash)
  turn.files.set(path, {
    path,
    beforeHash,
    afterHash: null,
  })
}

/** The text a snapshot holds, or undefined when the blob is gone or unreadable. */
const textOf = (content: Buffer | undefined) => content?.toString('utf8')

/** A final newline is not an empty line of its own. */
const linesOf = (text: string) => {
  if (!text) {
    return []
  }

  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
}

/**
 * Without a diff library: the lines the two versions share at the start and at the end are not part of
 * the change, and both leftovers are.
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

const changesOf = (
  turn: Turn,
  files: readonly CheckpointFile[],
  afterByPath: ReadonlyMap<string, Buffer | undefined>,
): ChatFileChange[] => {
  const captured = new Map(files.map((file) => [file.path, file]))
  const changes: ChatFileChange[] = []

  for (const [path, seen] of turn.touched) {
    const file = captured.get(path)

    if (!file) {
      if (!seen.existed && !stillThere(path)) {
        continue
      }

      changes.push({ path, status: seen.existed ? 'modified' : 'created' })

      continue
    }

    const beforeHash = file.beforeHash
    const after = afterByPath.get(path)

    if (beforeHash === null && !after) {
      continue
    }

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

export const commitTurn = (turn: Turn | null, keep: number): ChatFileChange[] => {
  if (!turn) {
    return []
  }

  const afterByPath = new Map<string, Buffer | undefined>()
  const files = [...turn.files.values()].map((file) => {
    const content = readIfFile(file.path).content
    afterByPath.set(file.path, content)

    return {
      ...file,
      afterHash: content ? hashOf(content) : null,
    }
  })
  const changes = changesOf(turn, files, afterByPath)
  const changedFiles = files.filter((file) => file.beforeHash !== file.afterHash)

  try {
    if (changedFiles.length > 0) {
      insertCheckpoint({
        sessionId: turn.sessionId,
        seq: turn.seq,
        files: changedFiles,
      })
      pruneSessionCheckpoints(turn.sessionId, keep)
    }
  } finally {
    unpinTurn(turn)
    turn.files.clear()
    turn.touched.clear()
  }

  return changes
}

/**
 * The file as the turn that answered prompt `seq` found it, and whether something changed it since.
 * Null when retention dropped that turn: a diff without its "before" would be a fiction.
 */
export const turnBefore = async (sessionId: string, seq: number, path: string) => {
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
const planOf = (entries: readonly CheckpointEntry[]) => {
  const earliest = new Map<string, CheckpointEntry>()
  const latest = new Map<string, CheckpointEntry>()

  for (const entry of entries) {
    if (!earliest.has(entry.path)) {
      earliest.set(entry.path, entry)
    }

    latest.set(entry.path, entry)
  }

  const conflicts = createHash('sha256')
  const files = [...earliest.values()].map<RollbackFilePlan>((entry) => {
    const current = contentHashOf(entry.path)
    const left = latest.get(entry.path)?.afterHash ?? null

    const conflict = current !== left && current !== entry.beforeHash
    if (conflict) {
      conflicts.update(JSON.stringify([entry.path, current, entry.beforeHash]))
    }

    return {
      path: entry.path,
      // A null `before` is the file the turn created, so the rollback deletes it again
      action: entry.beforeHash ? 'restore' : 'delete',
      beforeHash: entry.beforeHash,
      conflict,
    }
  })

  return {
    files,
    confirmation: files.some((file) => file.conflict) ? conflicts.digest('hex') : undefined,
  }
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
    ...planOf(checkpointsFrom(sessionId, row.seq)),
  }
}

const writeBytes = (path: string, content: Buffer) => {
  mkdirSync(dirname(path), { recursive: true })
  const pending = `${path}.${process.pid}.tmp`
  const existing = statSync(path, { throwIfNoEntry: false })
  writeFileSync(pending, content, { mode: existing?.mode })
  if (existing && process.platform !== 'win32') {
    chmodSync(pending, existing.mode & 0o777)
  }
  renameSync(pending, path)
}

/**
 * Files are restored first: a message cut that succeeded while a file failed would leave the
 * conversation claiming work that is still on disk.
 */
export const applyRollback = (plan: RollbackPlan, confirmation?: string): RollbackResult => {
  if (plan.confirmation !== confirmation) {
    throw new AppError('chat.rollbackChanged')
  }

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
  for (const blob of releaseStaleBlobs(pinnedBlobs)) {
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

const readBlob = (hash: string) => readIfFile(blobPath(hash)).content
